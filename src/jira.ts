/**
 * Jira and Confluence REST adapter. Converts API payloads into the plain core model.
 * All calls run as the current user, so Tracegate never shows an issue the user cannot see.
 */
import api, { route } from '@forge/api'
import { isRequirement, isTest } from './core/analyze'
import type { ChangeEvent, IssueLite, ScopeData, Settings } from './core/types'

export type Requester = Pick<ReturnType<typeof api.asUser>, 'requestJira' | 'requestConfluence'>

export const FIELDS = ['summary', 'issuetype', 'status', 'labels', 'fixVersions', 'issuelinks', 'created']

const RETRYABLE = new Set([429, 502, 503, 504])

/** Seconds to wait before retry `attempt` (0-based): Retry-After when given, else exponential backoff. */
export function retryDelayMs(attempt: number, retryAfter: string | null | undefined): number {
  const header = retryAfter ? Number(retryAfter) : NaN
  const base = Number.isFinite(header) && header >= 0 ? header * 1000 : 500 * 2 ** attempt
  return Math.min(base, 4000)
}

/**
 * Wraps a Forge requester so that rate limits (429) and transient gateway errors are retried up to
 * three times, honouring Retry-After and capping each wait at 4 s to stay inside the function timeout.
 */
export function resilient(req: Requester, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Requester {
  const wrap =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (fn: (...a: any[]) => Promise<any>) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async (...args: any[]) => {
      for (let attempt = 0; ; attempt++) {
        const res = await fn(...args)
        if (!RETRYABLE.has(res.status) || attempt >= 3) return res
        await sleep(retryDelayMs(attempt, res.headers?.get?.('Retry-After')))
      }
    }
  return { requestJira: wrap(req.requestJira.bind(req)), requestConfluence: wrap(req.requestConfluence.bind(req)) } as Requester
}

export class JiraError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

async function json<T>(res: { ok: boolean; status: number; text(): Promise<string> }, what: string): Promise<T> {
  const body = await res.text()
  if (!res.ok) throw new JiraError(res.status, `${what} failed (${res.status}): ${body.slice(0, 300)}`)
  return (body ? JSON.parse(body) : {}) as T
}

/** Quote a value for JQL. */
export function jqlString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toIssue(raw: any): IssueLite {
  const f = raw.fields ?? {}
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const links = (f.issuelinks ?? []).map((l: any) => ({
    key: (l.outwardIssue ?? l.inwardIssue)?.key as string,
    type: (l.type?.name ?? 'Relates') as string,
  }))
  return {
    id: raw.id ? String(raw.id) : undefined,
    key: raw.key,
    summary: f.summary ?? '',
    type: f.issuetype?.name ?? '',
    status: f.status?.name ?? '',
    statusCategory: f.status?.statusCategory?.key ?? 'new',
    labels: f.labels ?? [],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fixVersions: (f.fixVersions ?? []).map((v: any) => v.name),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    links: links.filter((l: any) => !!l.key),
    created: f.created ? Date.parse(f.created) : 0,
  }
}

/** Enhanced JQL search with token pagination. */
export async function search(req: Requester, jql: string, limit = 500): Promise<IssueLite[]> {
  const out: IssueLite[] = []
  let nextPageToken: string | undefined
  do {
    const res = await req.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields: FIELDS, maxResults: 100, nextPageToken }),
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = await json<{ issues?: any[]; nextPageToken?: string; isLast?: boolean }>(res, 'Issue search')
    for (const raw of page.issues ?? []) out.push(toIssue(raw))
    nextPageToken = page.isLast === false || page.nextPageToken ? page.nextPageToken : undefined
  } while (nextPageToken && out.length < limit)
  return out
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** A changelog time: the per-issue API sends an ISO string, the bulk API sends epoch milliseconds. */
export function changeTime(created: unknown): number {
  if (typeof created === 'number') return created
  if (typeof created === 'string' && /^\d+$/.test(created)) return Number(created)
  return Date.parse(String(created))
}

export function toChanges(values: any[]): ChangeEvent[] {
  const out: ChangeEvent[] = []
  for (const h of values ?? []) {
    const at = changeTime(h.created)
    if (Number.isNaN(at)) continue
    for (const it of h.items ?? []) {
      out.push({ at, field: String(it.field ?? it.fieldId ?? '').toLowerCase(), from: it.fromString ?? it.from ?? null, to: it.toString ?? it.to ?? null })
    }
  }
  return out
}

export async function changelog(req: Requester, key: string): Promise<ChangeEvent[]> {
  const out: ChangeEvent[] = []
  let startAt = 0
  for (let guard = 0; guard < 10; guard++) {
    const res = await req.requestJira(route`/rest/api/3/issue/${key}/changelog?startAt=${startAt}&maxResults=100`, {
      headers: { Accept: 'application/json' },
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = await json<{ values?: any[]; isLast?: boolean; total?: number }>(res, `Changelog of ${key}`)
    out.push(...toChanges(page.values ?? []))
    startAt += page.values?.length ?? 0
    if (page.isLast !== false || !page.values?.length) break
  }
  return out
}

const LOG_FIELDS = ['summary', 'description', 'labels', 'status']

/**
 * Changelogs for many issues in few calls (bulk changelog API), keyed by issue key.
 * Returns null when the endpoint is not available, so callers can fall back to per-issue calls.
 */
export async function bulkChangelogs(req: Requester, issues: { id?: string; key: string }[]): Promise<Record<string, ChangeEvent[]> | null> {
  const withId = issues.filter((i) => i.id)
  if (withId.length !== issues.length) return null
  const keyById = Object.fromEntries(withId.map((i) => [i.id as string, i.key]))
  const out: Record<string, ChangeEvent[]> = Object.fromEntries(issues.map((i) => [i.key, [] as ChangeEvent[]]))
  for (let i = 0; i < withId.length; i += 1000) {
    const chunk = withId.slice(i, i + 1000).map((x) => x.key)
    let nextPageToken: string | undefined
    for (let guard = 0; guard < 50; guard++) {
      const res = await req.requestJira(route`/rest/api/3/changelog/bulkfetch`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueIdsOrKeys: chunk, fieldIds: LOG_FIELDS, maxResults: 1000, nextPageToken }),
      })
      if (!res.ok) return null
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page = (await res.json()) as { issueChangeLogs?: { issueId: string; changeHistories?: any[] }[]; nextPageToken?: string }
      // The endpoint is experimental: if the shape is not the one we expect, use the stable per-issue API.
      if (!Array.isArray(page.issueChangeLogs)) return null
      for (const log of page.issueChangeLogs) {
        const key = keyById[String(log.issueId)]
        if (key) out[key].push(...toChanges(log.changeHistories ?? []))
      }
      nextPageToken = page.nextPageToken
      if (!nextPageToken) break
    }
  }
  // The bulk endpoint can return the same history entry twice (JRACLOUD-94906): keep one of each.
  for (const key of Object.keys(out)) out[key] = dedupeChanges(out[key])
  return out
}

export function dedupeChanges(events: ChangeEvent[]): ChangeEvent[] {
  const seen = new Set<string>()
  return events.filter((e) => {
    const k = `${e.at}|${e.field}|${e.from}|${e.to}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Run async jobs with a concurrency limit. */
export async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

export function scopeJql(projectKey: string, version?: string | null): string {
  const base = `project = ${jqlString(projectKey)}`
  return version ? `${base} AND fixVersion = ${jqlString(version)}` : base
}

/** Fetch everything the analysis needs for a project, optionally restricted to one fix version. */
export async function fetchScope(req: Requester, projectKey: string, version: string | null, s: Settings): Promise<ScopeData> {
  const issues = await search(req, `${scopeJql(projectKey, version)} ORDER BY key ASC`)
  const inScope = new Set(issues.map((i) => i.key))
  const missing = [...new Set(issues.flatMap((i) => i.links.map((l) => l.key)))].filter((k) => !inScope.has(k))
  const linked: Record<string, IssueLite> = {}
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50)
    for (const it of await search(req, `key in (${chunk.map(jqlString).join(',')})`, 50)) linked[it.key] = it
  }
  const all = [...issues, ...Object.values(linked)]
  const needLog = all.filter((i) => isRequirement(i, s) || isTest(i, s))
  let changes = await bulkChangelogs(req, needLog).catch(() => null)
  if (!changes) {
    const logs = await pool(needLog, 8, (i) => changelog(req, i.key))
    changes = {}
    needLog.forEach((i, n) => ((changes as Record<string, ChangeEvent[]>)[i.key] = logs[n]))
  }
  return { scope: version ? `${projectKey} ${version}` : `${projectKey} (all issues)`, issues, linked, changelog: changes }
}

export async function siteUrl(req: Requester): Promise<string> {
  const res = await req.requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } })
  const info = await json<{ baseUrl?: string }>(res, 'Server info')
  return (info.baseUrl ?? '').replace(/\/$/, '')
}

export interface VersionLite {
  id: string
  name: string
  released: boolean
  releaseDate?: string
}

export async function versions(req: Requester, projectKey: string): Promise<VersionLite[]> {
  const res = await req.requestJira(route`/rest/api/3/project/${projectKey}/versions`, { headers: { Accept: 'application/json' } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const list = await json<any[]>(res, 'Versions')
  return list
    .filter((v) => !v.archived)
    .map((v) => ({ id: String(v.id), name: v.name, released: !!v.released, releaseDate: v.releaseDate }))
    .sort((a, b) => Number(a.released) - Number(b.released))
}

export interface SpaceLite {
  id: string
  key: string
  name: string
}

export async function spaces(req: Requester): Promise<SpaceLite[]> {
  const res = await req.requestConfluence(route`/wiki/api/v2/spaces?limit=100&status=current`, { headers: { Accept: 'application/json' } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const page = await json<{ results?: any[] }>(res, 'Confluence spaces')
  return (page.results ?? []).map((s) => ({ id: String(s.id), key: s.key, name: s.name }))
}

export async function createPage(req: Requester, spaceId: string, title: string, storage: string, site = ''): Promise<{ id: string; url: string }> {
  const res = await req.requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const page = await json<any>(res, 'Create Confluence page')
  return { id: String(page.id), url: pageUrl(page, site) }
}

/** Absolute URL of a created Confluence page: _links.base + webui, or the site URL + /wiki + webui. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pageUrl(page: any, site = ''): string {
  const web: string = page?._links?.webui ?? ''
  if (!web) return ''
  if (/^https?:/.test(web)) return web
  const base: string = page?._links?.base ?? (site ? `${site.replace(/\/$/, '')}/wiki` : '')
  return base ? `${base}${web}` : ''
}
