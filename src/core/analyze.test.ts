import { describe, expect, it } from 'vitest'
import { analyze, isDefect, isRequirement, isTest, summarize, testResult, textChangedAt, traceRequirement } from './analyze'
import { SAMPLE } from './sample'
import { DEFAULT_SETTINGS, type ChangeEvent, type IssueLite, type ScopeData } from './types'

const S = DEFAULT_SETTINGS
const T0 = Date.UTC(2026, 11, 1, 9, 0)

function issue(key: string, over: Partial<IssueLite> = {}): IssueLite {
  return {
    key,
    summary: key,
    type: 'Task',
    status: 'To Do',
    statusCategory: 'new',
    labels: [],
    fixVersions: [],
    links: [],
    created: T0,
    ...over,
  }
}

/** Simulate what Jira returns after the sample loader ran, in the loader's order. */
function sampleScope(): ScopeData {
  const keyOf = (ref: string) => `PUMP-${SAMPLE.findIndex((s) => s.ref === ref) + 1}`
  const issues: IssueLite[] = []
  const changelog: Record<string, ChangeEvent[]> = {}
  for (const s of SAMPLE) {
    const key = keyOf(s.ref)
    issues.push(
      issue(key, {
        summary: s.revise?.summary ?? s.summary,
        type: s.kind === 'defect' ? 'Bug' : 'Task',
        labels: s.result ? [...s.labels, s.result] : s.labels,
        fixVersions: ['2.4.0'],
      }),
    )
    changelog[key] = []
  }
  // Links are symmetric in Jira.
  for (const s of SAMPLE) {
    for (const target of s.links) {
      const a = issues.find((i) => i.key === keyOf(s.ref))!
      const b = issues.find((i) => i.key === keyOf(target))!
      const type = s.kind === 'defect' ? 'Blocks' : 'Relates'
      a.links.push({ key: b.key, type })
      b.links.push({ key: a.key, type })
    }
  }
  // Results are recorded at T0 + 1h, then R3 is revised at T0 + 2h.
  for (const s of SAMPLE.filter((x) => x.result)) {
    const before = s.labels.join(' ')
    changelog[keyOf(s.ref)].push({ at: T0 + 3600e3, field: 'labels', from: before, to: `${before} ${s.result}` })
  }
  for (const s of SAMPLE.filter((x) => x.revise)) {
    changelog[keyOf(s.ref)].push({ at: T0 + 7200e3, field: 'summary', from: s.summary, to: s.revise!.summary! })
    changelog[keyOf(s.ref)].push({ at: T0 + 7200e3, field: 'description', from: null, to: null })
  }
  return { scope: 'PUMP 2.4.0', issues, linked: {}, changelog }
}

describe('classification', () => {
  it('uses labels and issue types, case-insensitively', () => {
    expect(isRequirement(issue('A', { labels: ['Requirement'] }), S)).toBe(true)
    expect(isRequirement(issue('A', { type: 'Requirement' }), S)).toBe(true)
    expect(isTest(issue('A', { labels: ['TEST'] }), S)).toBe(true)
    expect(isTest(issue('A', { type: 'Test Case' }), S)).toBe(true)
    expect(isDefect(issue('A', { type: 'Bug' }), S)).toBe(true)
  })
  it('never treats a requirement as a test or a defect', () => {
    const both = issue('A', { type: 'Bug', labels: ['requirement', 'test'] })
    expect(isRequirement(both, S)).toBe(true)
    expect(isTest(both, S)).toBe(false)
    expect(isDefect(both, S)).toBe(false)
  })
})

describe('test results', () => {
  it('reads labels and the time they were added', () => {
    const t = issue('T', { labels: ['test', 'passed'] })
    const log: ChangeEvent[] = [{ at: T0 + 5, field: 'labels', from: 'test', to: 'test passed' }]
    expect(testResult(t, log, S)).toEqual({ result: 'PASS', resultAt: T0 + 5 })
  })
  it('lets a fail label win over a pass label', () => {
    expect(testResult(issue('T', { labels: ['passed', 'failed'] }), [], S).result).toBe('FAIL')
  })
  it('falls back to status names', () => {
    const t = issue('T', { status: 'Failed' })
    const log: ChangeEvent[] = [{ at: T0 + 9, field: 'status', from: 'To Do', to: 'Failed' }]
    expect(testResult(t, log, S)).toEqual({ result: 'FAIL', resultAt: T0 + 9 })
    expect(testResult(issue('T', { status: 'Verified' }), [], S).result).toBe('PASS')
  })
  it('uses the creation time when the result was set at creation', () => {
    expect(testResult(issue('T', { labels: ['passed'] }), [], S)).toEqual({ result: 'PASS', resultAt: T0 })
  })
  it('reports no result when nothing is recorded', () => {
    expect(testResult(issue('T', { status: 'In Progress' }), [], S)).toEqual({ result: 'NOT_RUN', resultAt: null })
  })
  it('takes the latest time the result label was added', () => {
    const t = issue('T', { labels: ['passed'] })
    const log: ChangeEvent[] = [
      { at: T0 + 1, field: 'labels', from: '', to: 'passed' },
      { at: T0 + 2, field: 'labels', from: 'passed', to: '' },
      { at: T0 + 3, field: 'labels', from: '', to: 'passed' },
    ]
    expect(testResult(t, log, S).resultAt).toBe(T0 + 3)
  })
})

describe('requirement text changes', () => {
  it('only counts summary and description', () => {
    const log: ChangeEvent[] = [
      { at: T0 + 1, field: 'description', from: null, to: null },
      { at: T0 + 5, field: 'labels', from: '', to: 'x' },
    ]
    expect(textChangedAt(log)).toBe(T0 + 1)
    expect(textChangedAt([])).toBeNull()
  })
})

describe('sample release', () => {
  const report = analyze(sampleScope(), S, T0 + 1e7)
  const byReq = (summaryStart: string) => report.requirements.find((r) => r.summary.startsWith(summaryStart))!
  const checks = (summaryStart: string) => byReq(summaryStart).findings.map((f) => f.check)

  it('is blocked, with every check represented', () => {
    expect(report.verdict).toBe('BLOCKED')
    expect(new Set(report.findings.map((f) => f.check))).toEqual(
      new Set(['UNTESTED', 'FAILED', 'OPEN_DEFECT', 'STALE', 'NOT_RUN', 'NOT_APPROVED', 'ORPHAN_TEST']),
    )
    expect(report.counts).toEqual({ blocker: 3, high: 1, medium: 2, low: 1 })
  })
  it('verifies only the two clean requirements', () => {
    expect(report.requirements).toHaveLength(7)
    expect(report.verified).toBe(2)
    expect(byReq('Raise an audible alarm').state).toBe('VERIFIED')
    expect(byReq('Round calculated doses').state).toBe('VERIFIED')
    expect(byReq('Round calculated doses').tests).toHaveLength(2)
  })
  it('names the right gap for each requirement', () => {
    expect(checks('Lock the screen')).toEqual(['STALE'])
    expect(byReq('Lock the screen').state).toBe('AT_RISK')
    expect(checks('Record every dose change')).toEqual(['FAILED'])
    expect(checks('Warn the user')).toEqual(['UNTESTED'])
    expect(checks('Show flow rates')).toEqual(['NOT_RUN', 'NOT_APPROVED'])
    expect(checks('Export the therapy report')).toEqual(['OPEN_DEFECT'])
  })
  it('finds the orphan smoke test and sorts findings by severity', () => {
    expect(report.orphanTests.map((t) => t.summary)).toEqual(['TC-170 Smoke test: app starts on Android 15'])
    const sev = report.findings.map((f) => f.severity)
    expect(sev).toEqual([...sev].sort((a, b) => ['blocker', 'high', 'medium', 'low'].indexOf(a) - ['blocker', 'high', 'medium', 'low'].indexOf(b)))
  })
  it('summarizes in one sentence per part', () => {
    expect(summarize(report)).toBe('2 of 7 requirements in PUMP 2.4.0 are fully verified (29%). Gaps: 3 blockers, 1 high, 2 medium, 1 low.')
  })
})

describe('edge cases', () => {
  it('reports an empty scope', () => {
    const r = analyze({ scope: 'X', issues: [issue('X-1')], linked: {}, changelog: {} }, S)
    expect(r.verdict).toBe('EMPTY')
    expect(summarize(r)).toMatch(/No requirements found/)
  })
  it('is ready when every requirement has current passing evidence', () => {
    const req = issue('X-1', { labels: ['requirement', 'approved'], links: [{ key: 'X-2', type: 'Relates' }] })
    const test = issue('X-2', { labels: ['test', 'passed'], links: [{ key: 'X-1', type: 'Relates' }] })
    const r = analyze({ scope: 'X', issues: [req, test], linked: {}, changelog: {} }, S)
    expect(r.verdict).toBe('READY')
    expect(r.score).toBe(1)
  })
  it('follows links to tests outside the release scope', () => {
    const req = issue('X-1', { labels: ['requirement', 'approved'], links: [{ key: 'Y-9', type: 'Tests' }] })
    const test = issue('Y-9', { labels: ['test', 'failed'] })
    const t = traceRequirement(req, { scope: 'X', issues: [req], linked: { 'Y-9': test }, changelog: {} }, S)
    expect(t.findings.map((f) => f.check)).toEqual(['FAILED'])
  })
  it('ignores resolved defects and skips approval when it is not required', () => {
    const req = issue('X-1', { labels: ['requirement'], links: [{ key: 'X-2', type: 'Relates' }, { key: 'X-3', type: 'Blocks' }] })
    const test = issue('X-2', { labels: ['test', 'passed'] })
    const bug = issue('X-3', { type: 'Bug', statusCategory: 'done', status: 'Done' })
    const t = traceRequirement(req, { scope: 'X', issues: [req, test, bug], linked: {}, changelog: {} }, { ...S, requireApproval: false })
    expect(t.state).toBe('VERIFIED')
  })
  it('does not call a test stale when it was re-run after the change', () => {
    const req = issue('X-1', { labels: ['requirement', 'approved'], links: [{ key: 'X-2', type: 'Relates' }] })
    const test = issue('X-2', { labels: ['test', 'passed'] })
    const changelog = {
      'X-1': [{ at: T0 + 10, field: 'summary', from: 'a', to: 'b' }],
      'X-2': [{ at: T0 + 20, field: 'labels', from: 'test', to: 'test passed' }],
    }
    const t = traceRequirement(req, { scope: 'X', issues: [req, test], linked: {}, changelog }, S)
    expect(t.state).toBe('VERIFIED')
  })
  it('does not call a test an orphan when it points to a requirement outside the scope', () => {
    const test = issue('X-2', { labels: ['test', 'passed'], links: [{ key: 'Y-1', type: 'Relates' }] })
    const r = analyze({ scope: 'X', issues: [test], linked: { 'Y-1': issue('Y-1', { labels: ['requirement'] }) }, changelog: {} }, S)
    expect(r.orphanTests).toHaveLength(0)
  })
})
