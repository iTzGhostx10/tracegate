/**
 * Integration tests against a small in-memory Jira: the sample loader writes the sample release into
 * it through the REST calls the app really makes, then fetchScope + analyze read it back. This checks
 * the request shapes, the pagination and the end-to-end verdict before deploying to a real site.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@forge/api', () => ({
  default: {},
  // route`...` in tests: build the path string, keeping interpolated values.
  route: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((a, p, i) => a + p + (i < v.length ? String(v[i]) : ''), ''),
}))

import { analyze } from './core/analyze'
import { DEFAULT_SETTINGS } from './core/types'
import { fetchScope } from './jira'
import { loadSample } from './sample-loader'

interface FakeIssue {
  id: string
  key: string
  fields: Record<string, unknown>
  history: { created: string; items: { field: string; fromString: string | null; toString: string | null }[] }[]
}

class FakeJira {
  issues: FakeIssue[] = []
  versions: { id: string; name: string; released: boolean; archived: boolean }[] = []
  links: { type: string; a: string; b: string }[] = []
  clock = Date.UTC(2026, 11, 10, 9, 0)
  calls: string[] = []
  bulkPageSize = 1000
  rejectFixVersions = false
  throwOnVersionCreate = false
  issueTypes: { id: string; name: string; subtask?: boolean; hierarchyLevel?: number }[] = [
    { id: '1', name: 'Story' }, { id: '2', name: 'Task' }, { id: '3', name: 'Bug' }, { id: '4', name: 'Subtask', subtask: true },
  ]

  private now() {
    this.clock += 1000
    return new Date(this.clock).toISOString().replace('Z', '+0000')
  }

  private view(i: FakeIssue) {
    const links = this.links
      .filter((l) => l.a === i.key || l.b === i.key)
      .map((l) => (l.a === i.key ? { type: { name: l.type }, outwardIssue: { key: l.b } } : { type: { name: l.type }, inwardIssue: { key: l.a } }))
    return { id: i.id, key: i.key, fields: { ...i.fields, issuelinks: links } }
  }

  private matches(jql: string): FakeIssue[] {
    const keys = /key in \(([^)]*)\)/.exec(jql)
    if (keys) {
      const set = new Set(keys[1].split(',').map((k) => k.trim().replace(/"/g, '')))
      return this.issues.filter((i) => set.has(i.key))
    }
    const one = /key = "([^"]+)"/.exec(jql)
    if (one) return this.issues.filter((i) => i.key === one[1])
    const version = /fixVersion = "([^"]+)"/.exec(jql)
    return this.issues.filter((i) => !version || ((i.fields.fixVersions as { name: string }[]) ?? []).some((v) => v.name === version[1]))
  }

  requestJira = async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(init.body) : undefined
    this.calls.push(`${method} ${path.split('?')[0]}`)
    const ok = (data: unknown, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(data), json: async () => data })

    if (path === '/rest/api/3/project/PUMP' && method === 'GET') {
      return ok({ id: '10000', key: 'PUMP', issueTypes: this.issueTypes })
    }
    if (path === '/rest/api/3/project/PUMP/versions') return ok(this.versions)
    if (path === '/rest/api/3/version' && method === 'POST') {
      if (this.throwOnVersionCreate) throw new Error('NEEDS_AUTHENTICATION_ERR')
      const v = { id: String(20000 + this.versions.length), name: body.name, released: false, archived: false }
      this.versions.push(v)
      return ok(v, 201)
    }
    if (path === '/rest/api/3/issue/bulk' && method === 'POST' && this.rejectFixVersions && body.issueUpdates.some((u: { fields: Record<string, unknown> }) => u.fields.fixVersions)) {
      return ok({ issues: [], errors: body.issueUpdates.map((_: unknown, i: number) => ({ status: 400, failedElementNumber: i, elementErrors: { errors: { fixVersions: "Field 'fixVersions' cannot be set." } } })) }, 400)
    }
    if (path === '/rest/api/3/issue/bulk' && method === 'POST') {
      const created = body.issueUpdates.map((u: { fields: Record<string, unknown> }) => {
        const n = this.issues.length + 1
        const type = this.issueTypes.find((t) => t.id === (u.fields.issuetype as { id: string }).id)?.name
        const fv = ((u.fields.fixVersions as { id: string }[]) ?? []).map((x) => this.versions.find((v) => v.id === x.id)!)
        const issue: FakeIssue = {
          id: String(10000 + n),
          key: `PUMP-${n}`,
          fields: {
            summary: u.fields.summary,
            issuetype: { name: type },
            status: { name: 'To Do', statusCategory: { key: 'new' } },
            labels: [...(u.fields.labels as string[])],
            fixVersions: fv,
            created: this.now(),
          },
          history: [],
        }
        this.issues.push(issue)
        return { id: issue.id, key: issue.key }
      })
      return ok({ issues: created, errors: [] }, 201)
    }
    if (path === '/rest/api/3/issueLink' && method === 'POST') {
      this.links.push({ type: body.type.name, a: body.outwardIssue.key, b: body.inwardIssue.key })
      return ok({}, 201)
    }
    const put = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/.exec(path)
    if (put && method === 'PUT') {
      const i = this.issues.find((x) => x.key === put[1])!
      const at = this.now()
      for (const op of body.update?.labels ?? []) {
        const before = (i.fields.labels as string[]).join(' ')
        if (op.add) (i.fields.labels as string[]).push(op.add)
        i.history.push({ created: at, items: [{ field: 'labels', fromString: before, toString: (i.fields.labels as string[]).join(' ') }] })
      }
      for (const [f, v] of Object.entries(body.fields ?? {})) {
        i.history.push({ created: at, items: [{ field: f, fromString: f === 'summary' ? String(i.fields.summary) : null, toString: typeof v === 'string' ? v : null }] })
        if (f === 'summary') i.fields.summary = v
      }
      return ok({}, 204)
    }
    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      const all = this.matches(body.jql)
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0
      const page = all.slice(start, start + body.maxResults)
      const next = start + body.maxResults < all.length ? String(start + body.maxResults) : undefined
      return ok({ issues: page.map((i) => this.view(i)), nextPageToken: next, isLast: !next })
    }
    if (path === '/rest/api/3/changelog/bulkfetch' && method === 'POST') {
      const wanted = this.issues.filter((i) => body.issueIdsOrKeys.includes(i.key))
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0
      const page = wanted.slice(start, start + this.bulkPageSize)
      const next = start + this.bulkPageSize < wanted.length ? String(start + this.bulkPageSize) : undefined
      // Like the real endpoint: history times are epoch milliseconds here, ISO strings in the per-issue API.
      const ms = (h: FakeIssue['history'][number]) => ({ ...h, created: Date.parse(h.created) })
      return ok({ issueChangeLogs: page.map((i) => ({ issueId: i.id, changeHistories: i.history.map(ms) })), nextPageToken: next })
    }
    return ok({ errorMessages: [`not faked: ${method} ${path}`] }, 404)
  }

  requestConfluence = async () => ({ ok: false, status: 404, text: async () => '{}', json: async () => ({}) })
}

describe('sample release against a simulated Jira', () => {
  it('loads the sample and the check finds every gap', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const jira = new FakeJira()
    const p = loadSample(jira as never, 'PUMP')
    await vi.runAllTimersAsync()
    const res = await p
    vi.useRealTimers()
    expect(res.created).toBe(16)
    expect(res.version).toBe('2.4.0')
    expect(res.notes).toEqual([])
    expect(jira.links).toHaveLength(8) // 7 test links + 1 defect link

    const data = await fetchScope(jira as never, 'PUMP', '2.4.0', DEFAULT_SETTINGS)
    expect(data.issues).toHaveLength(16)
    const report = analyze(data, DEFAULT_SETTINGS)
    expect(report.verdict).toBe('BLOCKED')
    expect(report.counts).toEqual({ blocker: 3, high: 1, medium: 2, low: 1 })
    expect(report.findings.find((f) => f.check === 'STALE')?.issueKey).toBe('PUMP-3')
  })

  it('works on a Spanish site: picks Historia, Tarea and Error, never Epic', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const jira = new FakeJira()
    jira.issueTypes = [
      { id: '9', name: 'Epic', hierarchyLevel: 1 }, { id: '1', name: 'Historia' }, { id: '2', name: 'Tarea' },
      { id: '3', name: 'Error' }, { id: '4', name: 'Subtarea', subtask: true },
    ]
    const p = loadSample(jira as never, 'PUMP')
    await vi.runAllTimersAsync()
    await p
    vi.useRealTimers()
    const typeOf = (summary: string) => (jira.issues.find((i) => String(i.fields.summary).startsWith(summary))?.fields.issuetype as { name: string }).name
    expect(new Set(jira.issues.map((i) => (i.fields.issuetype as { name: string }).name))).not.toContain('Epic')
    expect(typeOf('TC-101')).toBe('Tarea')
    expect(jira.issues.filter((i) => (i.fields.issuetype as { name: string }).name === 'Error')).toHaveLength(1)
    const report = analyze(await fetchScope(jira as never, 'PUMP', '2.4.0', DEFAULT_SETTINGS), DEFAULT_SETTINGS)
    expect(report.counts).toEqual({ blocker: 3, high: 1, medium: 2, low: 1 })
  })

  it('pages through search results and bulk changelogs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const jira = new FakeJira()
    jira.bulkPageSize = 5
    const p = loadSample(jira as never, 'PUMP')
    await vi.runAllTimersAsync()
    await p
    vi.useRealTimers()
    // Make search pages small too by asking without a version (all 16 issues).
    const data = await fetchScope(jira as never, 'PUMP', null, DEFAULT_SETTINGS)
    expect(data.issues).toHaveLength(16)
    expect(jira.calls.filter((c) => c === 'POST /rest/api/3/changelog/bulkfetch').length).toBeGreaterThan(1)
    expect(analyze(data, DEFAULT_SETTINGS).counts.high).toBe(1)
  })
})

describe('user without rights to create releases', () => {
  it('still loads the sample into the whole project and explains why', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const jira = new FakeJira()
    jira.throwOnVersionCreate = true
    const p = loadSample(jira as never, 'PUMP')
    await vi.runAllTimersAsync()
    const res = await p
    vi.useRealTimers()
    expect(res.created).toBe(16)
    expect(res.version).toBeNull()
    expect(res.notes.join(' ')).toMatch(/create a release named 2\.4\.0/)
    const report = analyze(await fetchScope(jira as never, 'PUMP', null, DEFAULT_SETTINGS), DEFAULT_SETTINGS)
    expect(report.counts).toEqual({ blocker: 3, high: 1, medium: 2, low: 1 })
  })
})

describe('team-managed project without releases', () => {
  it('retries without fix versions and checks the whole project', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const jira = new FakeJira()
    jira.rejectFixVersions = true
    const p = loadSample(jira as never, 'PUMP')
    await vi.runAllTimersAsync()
    const res = await p
    vi.useRealTimers()
    expect(res.created).toBe(16)
    expect(res.version).toBeNull()
    expect(res.notes.join(' ')).toMatch(/whole project/)
    const report = analyze(await fetchScope(jira as never, 'PUMP', null, DEFAULT_SETTINGS), DEFAULT_SETTINGS)
    expect(report.counts).toEqual({ blocker: 3, high: 1, medium: 2, low: 1 })
  })
})
