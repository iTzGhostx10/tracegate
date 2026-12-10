import type {
  ChangeEvent,
  Finding,
  IssueLite,
  Report,
  ReqState,
  RequirementTrace,
  Result,
  ScopeData,
  Settings,
  Severity,
  TestEvidence,
  Verdict,
} from './types'

const lower = (xs: string[]) => xs.map((x) => x.trim().toLowerCase()).filter(Boolean)
const hasLabel = (issue: IssueLite, label: string) =>
  !!label && issue.labels.some((l) => l.toLowerCase() === label.trim().toLowerCase())
const isType = (issue: IssueLite, types: string[]) => lower(types).includes(issue.type.toLowerCase())

export function isRequirement(issue: IssueLite, s: Settings): boolean {
  return hasLabel(issue, s.requirementLabel) || isType(issue, s.requirementTypes)
}

export function isTest(issue: IssueLite, s: Settings): boolean {
  return !isRequirement(issue, s) && (hasLabel(issue, s.testLabel) || isType(issue, s.testTypes))
}

export function isDefect(issue: IssueLite, s: Settings): boolean {
  return !isRequirement(issue, s) && !isTest(issue, s) && (hasLabel(issue, s.defectLabel) || isType(issue, s.defectTypes))
}

export function isApproved(issue: IssueLite, s: Settings): boolean {
  return issue.statusCategory === 'done' || /approv/i.test(issue.status) || hasLabel(issue, s.approvalLabel)
}

/** Labels added by one changelog entry ("labels" changes store space-separated lists). */
function labelsAdded(e: ChangeEvent): string[] {
  const before = new Set(lower((e.from ?? '').split(/\s+/)))
  return lower((e.to ?? '').split(/\s+/)).filter((l) => !before.has(l))
}

/**
 * Result of a test and when it was recorded.
 * Labels win over status; a fail label wins over a pass label, so a test marked both is never "green".
 */
export function testResult(issue: IssueLite, log: ChangeEvent[], s: Settings): { result: Result; resultAt: number | null } {
  const fail = lower(s.failLabels)
  const pass = lower(s.passLabels)
  const labels = lower(issue.labels)
  let result: Result = 'NOT_RUN'
  let source: 'label' | 'status' | null = null
  let matching: string[] = []
  if (labels.some((l) => fail.includes(l))) {
    result = 'FAIL'
    source = 'label'
    matching = fail
  } else if (labels.some((l) => pass.includes(l))) {
    result = 'PASS'
    source = 'label'
    matching = pass
  } else if (/fail/i.test(issue.status)) {
    result = 'FAIL'
    source = 'status'
  } else if (/pass|verified/i.test(issue.status)) {
    result = 'PASS'
    source = 'status'
  }
  if (!source) return { result, resultAt: null }

  let resultAt: number | null = null
  for (const e of log) {
    const hit =
      source === 'label'
        ? e.field === 'labels' && labelsAdded(e).some((l) => matching.includes(l))
        : e.field === 'status' && (e.to ?? '').toLowerCase() === issue.status.toLowerCase()
    if (hit && (resultAt === null || e.at > resultAt)) resultAt = e.at
  }
  // A result set at creation time has no changelog entry: it was recorded when the issue was created.
  return { result, resultAt: resultAt ?? issue.created }
}

/** Last change to the requirement's text after it was created. */
export function textChangedAt(log: ChangeEvent[]): number | null {
  let at: number | null = null
  for (const e of log) {
    if ((e.field === 'summary' || e.field === 'description') && (at === null || e.at > at)) at = e.at
  }
  return at
}

const SEVERITY_ORDER: Severity[] = ['blocker', 'high', 'medium', 'low']
export const severityRank = (s: Severity) => SEVERITY_ORDER.indexOf(s)

export function fmtDate(ms: number): string {
  // Seconds matter: a requirement can be revised a minute or less after its test passed.
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
}

function stateOf(findings: Finding[]): ReqState {
  if (findings.some((f) => f.severity === 'blocker')) return 'BLOCKED'
  if (findings.length > 0) return 'AT_RISK'
  return 'VERIFIED'
}

/** Trace one requirement against its linked tests and defects. */
export function traceRequirement(req: IssueLite, data: ScopeData, s: Settings): RequirementTrace {
  const lookup = (key: string) => data.issues.find((i) => i.key === key) ?? data.linked[key]
  const linked = req.links.map((l) => lookup(l.key)).filter((i): i is IssueLite => !!i)
  const tests: TestEvidence[] = linked
    .filter((i) => isTest(i, s))
    .map((t) => ({ key: t.key, summary: t.summary, ...testResult(t, data.changelog[t.key] ?? [], s) }))
  const openDefects = linked
    .filter((i) => isDefect(i, s) && i.statusCategory !== 'done')
    .map((d) => ({ key: d.key, summary: d.summary }))
  const changedAt = textChangedAt(data.changelog[req.key] ?? [])
  const approved = isApproved(req, s)
  const findings: Finding[] = []
  const f = (x: Omit<Finding, 'issueKey'>) => findings.push({ ...x, issueKey: req.key })

  if (tests.length === 0) {
    f({
      check: 'UNTESTED',
      severity: 'blocker',
      related: [],
      message: 'No test is linked to this requirement, so nothing shows it was verified.',
      fix: `Link a test case to ${req.key} (any link type) and record its result.`,
    })
  }
  for (const t of tests.filter((t) => t.result === 'FAIL')) {
    f({
      check: 'FAILED',
      severity: 'blocker',
      related: [t.key],
      message: `Test ${t.key} fails${t.resultAt ? ` (recorded ${fmtDate(t.resultAt)})` : ''}.`,
      fix: `Fix the cause and re-run ${t.key}, or raise a defect and get a documented risk acceptance.`,
    })
  }
  for (const d of openDefects) {
    f({
      check: 'OPEN_DEFECT',
      severity: 'blocker',
      related: [d.key],
      message: `Open defect ${d.key} is linked: "${d.summary}".`,
      fix: `Resolve ${d.key}, or record why it is acceptable for this release.`,
    })
  }
  if (changedAt !== null) {
    for (const t of tests.filter((t) => t.result === 'PASS' && t.resultAt !== null && t.resultAt < changedAt)) {
      f({
        check: 'STALE',
        severity: 'high',
        related: [t.key],
        message: `The requirement text changed on ${fmtDate(changedAt)}, after ${t.key} passed on ${fmtDate(t.resultAt as number)}. The evidence covers an older version of the requirement.`,
        fix: `Re-run ${t.key} against the current text of ${req.key} and record the new result.`,
      })
    }
  }
  for (const t of tests.filter((t) => t.result === 'NOT_RUN')) {
    f({
      check: 'NOT_RUN',
      severity: 'medium',
      related: [t.key],
      message: `Test ${t.key} has no recorded result.`,
      fix: `Run ${t.key} and add a "${s.passLabels[0] ?? 'passed'}" or "${s.failLabels[0] ?? 'failed'}" label (or move it to a Passed/Failed status).`,
    })
  }
  if (s.requireApproval && !approved) {
    f({
      check: 'NOT_APPROVED',
      severity: 'medium',
      related: [],
      message: 'The requirement has not been approved.',
      fix: `Review and approve ${req.key} (Done status, an "Approved" status, or the "${s.approvalLabel}" label).`,
    })
  }

  return {
    key: req.key,
    summary: req.summary,
    status: req.status,
    approved,
    textChangedAt: changedAt,
    tests,
    openDefects,
    state: stateOf(findings),
    findings,
  }
}

export function analyze(data: ScopeData, s: Settings, now = Date.now()): Report {
  const reqs = data.issues.filter((i) => isRequirement(i, s))
  const requirements = reqs.map((r) => traceRequirement(r, data, s)).sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }))

  // Tests in scope that no requirement (in scope or linked) points to.
  const tracedTests = new Set(requirements.flatMap((r) => r.tests.map((t) => t.key)))
  const orphanTests: TestEvidence[] = data.issues
    .filter((i) => isTest(i, s) && !tracedTests.has(i.key))
    .filter((t) => !t.links.some((l) => {
      const other = data.issues.find((i) => i.key === l.key) ?? data.linked[l.key]
      return other ? isRequirement(other, s) : false
    }))
    .map((t) => ({ key: t.key, summary: t.summary, ...testResult(t, data.changelog[t.key] ?? [], s) }))

  const findings: Finding[] = requirements.flatMap((r) => r.findings)
  for (const t of orphanTests) {
    findings.push({
      check: 'ORPHAN_TEST',
      severity: 'low',
      issueKey: t.key,
      related: [],
      message: 'This test is not linked to any requirement, so it is not evidence for anything.',
      fix: `Link ${t.key} to the requirement it verifies, or remove it from the release.`,
    })
  }
  findings.sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.issueKey.localeCompare(b.issueKey, 'en', { numeric: true }))

  const counts: Record<Severity, number> = { blocker: 0, high: 0, medium: 0, low: 0 }
  for (const f of findings) counts[f.severity]++
  const verified = requirements.filter((r) => r.state === 'VERIFIED').length
  let verdict: Verdict
  if (requirements.length === 0) verdict = 'EMPTY'
  else if (counts.blocker > 0) verdict = 'BLOCKED'
  else if (counts.high + counts.medium > 0) verdict = 'AT_RISK'
  else verdict = 'READY'

  return {
    scope: data.scope,
    generatedAt: now,
    verdict,
    requirements,
    orphanTests,
    findings,
    counts,
    verified,
    score: requirements.length ? verified / requirements.length : 0,
  }
}

/** One-paragraph plain-language summary, used by the UI, the evidence page and the Rovo action. */
export function summarize(r: Report): string {
  if (r.verdict === 'EMPTY') {
    return `No requirements found in ${r.scope}. Mark requirements with the requirement label (or a Requirement issue type) and link their tests.`
  }
  const pct = Math.round(r.score * 100)
  const head = `${r.verified} of ${r.requirements.length} requirements in ${r.scope} are fully verified (${pct}%).`
  const parts: string[] = []
  if (r.counts.blocker) parts.push(`${r.counts.blocker} blocker${r.counts.blocker > 1 ? 's' : ''}`)
  if (r.counts.high) parts.push(`${r.counts.high} high`)
  if (r.counts.medium) parts.push(`${r.counts.medium} medium`)
  if (r.counts.low) parts.push(`${r.counts.low} low`)
  const tail =
    r.verdict === 'READY'
      ? 'Every requirement has passing, current evidence and no open defects.'
      : `Gaps: ${parts.join(', ')}.`
  return `${head} ${tail}`
}
