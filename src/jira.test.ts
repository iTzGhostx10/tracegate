import { describe, expect, it, vi } from 'vitest'

vi.mock('@forge/api', () => ({ default: {}, route: (s: TemplateStringsArray) => s.join('') }))

import { analyze } from './core/analyze'
import { DEFAULT_SETTINGS } from './core/types'
import { changeTime, jqlString, pool, scopeJql, toChanges, toIssue } from './jira'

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

describe('changelog times', () => {
  it('reads ISO strings (per-issue API) and epoch milliseconds (bulk API) alike', () => {
    const iso = '2026-12-10T12:00:01.500+0100'
    expect(changeTime(iso)).toBe(Date.parse(iso))
    expect(changeTime(Date.parse(iso))).toBe(Date.parse(iso))
    expect(changeTime(String(Date.parse(iso)))).toBe(Date.parse(iso))
    expect(toChanges([{ created: 'garbage', items: [{ field: 'labels' }] }])).toEqual([])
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

describe('resilient requester', () => {
  it('retries 429 with Retry-After, then returns the success', async () => {
    const { resilient, retryDelayMs } = await import('./jira')
    const statuses = [429, 503, 200]
    const waits: number[] = []
    const fake = {
      requestJira: async () => {
        const status = statuses.shift()!
        return { ok: status === 200, status, headers: { get: (h: string) => (h === 'Retry-After' && status === 429 ? '2' : null) }, text: async () => '{}' }
      },
      requestConfluence: async () => ({ ok: true, status: 200 }),
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = resilient(fake as any, async (ms) => void waits.push(ms))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await r.requestJira('/x' as any)
    expect(res.status).toBe(200)
    expect(waits).toEqual([2000, 1000])
    expect(retryDelayMs(5, null)).toBe(4000)
  })
  it('gives up after three retries and does not retry client errors', async () => {
    const { resilient } = await import('./jira')
    let calls = 0
    const fake = (status: number) => ({ requestJira: async () => (calls++, { ok: false, status, headers: { get: () => null } }), requestConfluence: async () => ({}) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await resilient(fake(429) as any, async () => {}).requestJira('/x' as any)).status).toBe(429)
    expect(calls).toBe(4)
    calls = 0
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await resilient(fake(404) as any, async () => {}).requestJira('/x' as any)).status).toBe(404)
    expect(calls).toBe(1)
  })
})

describe('bulk changelog safety', () => {
  it('falls back when the response shape is unexpected, and removes duplicate entries', async () => {
    const { bulkChangelogs, dedupeChanges } = await import('./jira')
    const odd = { requestJira: async () => ({ ok: true, status: 200, json: async () => ({ values: [] }), text: async () => '{}' }), requestConfluence: async () => ({}) }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await bulkChangelogs(odd as any, [{ id: '1', key: 'X-1' }])).toBeNull()
    const e = { at: 1, field: 'labels', from: 'a', to: 'a b' }
    expect(dedupeChanges([e, { ...e }, { ...e, at: 2 }])).toHaveLength(2)
  })
})

describe('Confluence page URL', () => {
  it('uses _links.base when present, the site otherwise', async () => {
    const { pageUrl } = await import('./jira')
    expect(pageUrl({ _links: { base: 'https://x.atlassian.net/wiki', webui: '/spaces/QA/pages/1/T' } })).toBe('https://x.atlassian.net/wiki/spaces/QA/pages/1/T')
    expect(pageUrl({ _links: { webui: '/spaces/QA/pages/1/T' } }, 'https://x.atlassian.net')).toBe('https://x.atlassian.net/wiki/spaces/QA/pages/1/T')
    expect(pageUrl({}, 'https://x.atlassian.net')).toBe('')
  })
})
