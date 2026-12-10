import { describe, expect, it, vi } from 'vitest'

vi.mock('@forge/api', () => ({ default: {}, route: (s: TemplateStringsArray) => s.join('') }))

import { analyze } from './core/analyze'
import { DEFAULT_SETTINGS } from './core/types'
import { jqlString, pool, scopeJql, toChanges, toIssue } from './jira'

// Shapes copied from Jira Cloud REST v3 responses (trimmed).
const rawReq = {
  id: '10001',
  key: 'PUMP-3',
  fields: {
    summary: 'Lock the screen after 30 s of inactivity',
    issuetype: { name: 'Story' },
    status: { name: 'To Do', statusCategory: { key: 'new' } },
    labels: ['requirement', 'approved'],
    fixVersions: [{ id: '10000', name: '2.4.0' }],
    created: '2026-12-10T02:00:00.000+0100',
    issuelinks: [
      { id: '1', type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { key: 'PUMP-11' } },
      { id: '2', type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'PUMP-16' } },
    ],
  },
}
const rawTest = {
  id: '10011',
  key: 'PUMP-11',
  fields: {
    summary: 'TC-130 Screen locks after inactivity timeout',
    issuetype: { name: 'Task' },
    status: { name: 'To Do', statusCategory: { key: 'new' } },
    labels: ['passed', 'test'],
    fixVersions: [{ id: '10000', name: '2.4.0' }],
    created: '2026-12-10T02:00:01.000+0100',
    issuelinks: [{ id: '1', type: { name: 'Relates' }, inwardIssue: { key: 'PUMP-3' } }],
  },
}
const reqHistory = [
  { id: '1', created: '2026-12-10T02:00:05.000+0100', items: [{ field: 'summary', fieldtype: 'jira', fromString: 'Lock the screen after 60 s of inactivity', toString: 'Lock the screen after 30 s of inactivity' }] },
  { id: '2', created: '2026-12-10T02:00:05.000+0100', items: [{ field: 'description', fieldtype: 'jira', from: null, fromString: 'old', to: null, toString: 'new' }] },
]
const testHistory = [{ id: '3', created: '2026-12-10T02:00:03.000+0100', items: [{ field: 'labels', fieldtype: 'jira', fromString: 'test', toString: 'passed test' }] }]

describe('Jira payload mapping', () => {
  it('maps issues, links in both directions and timestamps with offsets', () => {
    const i = toIssue(rawReq)
    expect(i).toMatchObject({ key: 'PUMP-3', type: 'Story', statusCategory: 'new', fixVersions: ['2.4.0'] })
    expect(i.links).toEqual([{ key: 'PUMP-11', type: 'Relates' }, { key: 'PUMP-16', type: 'Blocks' }])
    expect(i.created).toBe(Date.UTC(2026, 11, 10, 1, 0, 0))
  })
  it('maps changelog items using display strings', () => {
    const c = toChanges(testHistory)
    expect(c).toEqual([{ at: Date.UTC(2026, 11, 10, 1, 0, 3), field: 'labels', from: 'test', to: 'passed test' }])
  })
  it('detects stale evidence end to end from raw payloads', () => {
    const report = analyze(
      { scope: 'PUMP 2.4.0', issues: [toIssue(rawReq), toIssue(rawTest)], linked: {}, changelog: { 'PUMP-3': toChanges(reqHistory), 'PUMP-11': toChanges(testHistory) } },
      DEFAULT_SETTINGS,
    )
    expect(report.findings.map((f) => f.check)).toEqual(['STALE'])
  })
})

describe('helpers', () => {
  it('quotes JQL values safely', () => {
    expect(jqlString('2.4.0')).toBe('"2.4.0"')
    expect(jqlString('a "b" \\ c')).toBe('"a \\"b\\" \\\\ c"')
    expect(scopeJql('PUMP', '2.4.0')).toBe('project = "PUMP" AND fixVersion = "2.4.0"')
    expect(scopeJql('PUMP', null)).toBe('project = "PUMP"')
  })
  it('runs jobs with a concurrency limit and keeps order', async () => {
    let active = 0
    let peak = 0
    const out = await pool([1, 2, 3, 4, 5, 6], 2, async (x) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return x * 10
    })
    expect(out).toEqual([10, 20, 30, 40, 50, 60])
    expect(peak).toBe(2)
  })
})

describe('sample loader', () => {
  it('aligns created keys when some elements failed', async () => {
    const { alignKeys } = await import('./sample-loader')
    expect(alignKeys(['R1', 'R2', 'R3', 'T1'], ['P-1', 'P-2', 'P-3'], new Set([1]))).toEqual({ R1: 'P-1', R3: 'P-2', T1: 'P-3' })
    expect(alignKeys(['R1', 'R2'], ['P-1', 'P-2'], new Set())).toEqual({ R1: 'P-1', R2: 'P-2' })
  })
})

describe('bulk changelogs', () => {
  const issues = [{ id: '10001', key: 'PUMP-3' }, { id: '10011', key: 'PUMP-11' }]
  const fakeReq = (responses: { ok: boolean; body: unknown }[]) => {
    const calls: unknown[] = []
    return {
      calls,
      requestJira: async (_path: unknown, init: { body: string }) => {
        calls.push(JSON.parse(init.body))
        const r = responses.shift()!
        return { ok: r.ok, status: r.ok ? 200 : 404, json: async () => r.body, text: async () => JSON.stringify(r.body) }
      },
    }
  }
  it('maps issue ids back to keys and follows pagination', async () => {
    const { bulkChangelogs } = await import('./jira')
    const req = fakeReq([
      { ok: true, body: { issueChangeLogs: [{ issueId: '10001', changeHistories: reqHistory }], nextPageToken: 't2' } },
      { ok: true, body: { issueChangeLogs: [{ issueId: '10011', changeHistories: testHistory }] } },
    ])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out = await bulkChangelogs(req as any, issues)
    expect(out?.['PUMP-3'].map((c) => c.field)).toEqual(['summary', 'description'])
    expect(out?.['PUMP-11'].map((c) => c.field)).toEqual(['labels'])
    expect((req.calls[1] as { nextPageToken: string }).nextPageToken).toBe('t2')
  })
  it('returns null so the caller can fall back', async () => {
    const { bulkChangelogs } = await import('./jira')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await bulkChangelogs(fakeReq([{ ok: false, body: {} }]) as any, issues)).toBeNull()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await bulkChangelogs(fakeReq([]) as any, [{ key: 'X-1' }])).toBeNull()
  })
})
