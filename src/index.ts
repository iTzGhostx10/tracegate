import api from '@forge/api'
import { kvs } from '@forge/kvs'
import Resolver from '@forge/resolver'
import { analyze, isRequirement, isTest, summarize, traceRequirement, testResult } from './core/analyze'
import { evidencePage, evidenceTitle } from './core/evidence'
import { DEFAULT_SETTINGS, type Report, type Settings } from './core/types'
import { createPage, fetchScope, search, siteUrl, spaces, versions, changelog, jqlString, resilient, type Requester } from './jira'
import { changeItems, staleComment, staleTests, textChanged } from './core/watch'
import { route } from '@forge/api'
import { loadSample } from './sample-loader'

const settingsKey = (projectKey: string) => `settings:${projectKey}`

/** Requests as the current user (or the app), retried on rate limits and transient errors. */
const asUser = (): Requester => resilient(api.asUser())
const asApp = (): Requester => resilient(api.asApp())

export async function getSettings(projectKey: string): Promise<Settings> {
  const saved = (await kvs.get(settingsKey(projectKey))) as Partial<Settings> | undefined
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) }
}

function cleanSettings(input: Partial<Settings>): Settings {
  const list = (v: unknown, d: string[]) =>
    Array.isArray(v) ? v.map(String).map((x) => x.trim()).filter(Boolean) : typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : d
  const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d)
  const d = DEFAULT_SETTINGS
  return {
    requirementLabel: str(input.requirementLabel, d.requirementLabel),
    requirementTypes: list(input.requirementTypes, d.requirementTypes),
    testLabel: str(input.testLabel, d.testLabel),
    testTypes: list(input.testTypes, d.testTypes),
    defectTypes: list(input.defectTypes, d.defectTypes),
    defectLabel: str(input.defectLabel, d.defectLabel),
    passLabels: list(input.passLabels, d.passLabels),
    failLabels: list(input.failLabels, d.failLabels),
    approvalLabel: str(input.approvalLabel, d.approvalLabel),
    requireApproval: typeof input.requireApproval === 'boolean' ? input.requireApproval : d.requireApproval,
    watchChanges: typeof input.watchChanges === 'boolean' ? input.watchChanges : d.watchChanges,
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function projectKeyOf(context: any, payload: any): string {
  const key = payload?.projectKey ?? context?.extension?.project?.key ?? context?.extension?.issue?.key?.split('-')[0]
  if (!key) throw new Error('No project in context.')
  return String(key)
}

export async function runCheck(projectKey: string, version: string | null): Promise<Report> {
  const req = asUser()
  const s = await getSettings(projectKey)
  const data = await fetchScope(req, projectKey, version, s)
  return analyze(data, s)
}

const resolver = new Resolver()

resolver.define('init', async ({ context, payload }) => {
  const projectKey = projectKeyOf(context, payload)
  const req = asUser()
  const [vs, s, base] = await Promise.all([versions(req, projectKey).catch(() => []), getSettings(projectKey), siteUrl(req).catch(() => '')])
  return { projectKey, versions: vs, settings: s, siteUrl: base }
})

resolver.define('check', async ({ context, payload }) => {
  const projectKey = projectKeyOf(context, payload)
  const report = await runCheck(projectKey, payload?.version || null)
  return { report, summary: summarize(report) }
})

resolver.define('spaces', async () => spaces(asUser()))

resolver.define('publish', async ({ context, payload }) => {
  const projectKey = projectKeyOf(context, payload)
  const req = asUser()
  const report = await runCheck(projectKey, payload?.version || null)
  const base = await siteUrl(req)
  return createPage(req, String(payload.spaceId), evidenceTitle(report), evidencePage(report, base), base)
})

resolver.define('saveSettings', async ({ context, payload }) => {
  const projectKey = projectKeyOf(context, payload)
  const s = cleanSettings(payload?.settings ?? {})
  await kvs.set(settingsKey(projectKey), s)
  return s
})

resolver.define('loadSample', async ({ context, payload }) => {
  const projectKey = projectKeyOf(context, payload)
  return loadSample(asUser(), projectKey)
})

/** The trace for one requirement, or what a test verifies. Shared by the issue panel and the Rovo/MCP action. */
export async function issueTrace(key: string, req: Requester = asUser()) {
  const projectKey = key.split('-')[0]
  const s = await getSettings(projectKey)
  const [issue] = await search(req, `key = ${jqlString(key)}`, 1)
  if (!issue) throw new Error(`Issue ${key} not found.`)
  const linkedKeys = issue.links.map((l) => l.key)
  const linked = linkedKeys.length ? await search(req, `key in (${linkedKeys.map(jqlString).join(',')})`, 100) : []
  const byKey = Object.fromEntries(linked.map((i) => [i.key, i]))
  if (isRequirement(issue, s)) {
    const keys = [key, ...linked.filter((i) => isTest(i, s)).map((i) => i.key)]
    const logs = await Promise.all(keys.map((k) => changelog(req, k)))
    const trace = traceRequirement(issue, { scope: key, issues: [issue], linked: byKey, changelog: Object.fromEntries(keys.map((k, i) => [k, logs[i]])) }, s)
    return { kind: 'requirement' as const, trace }
  }
  if (isTest(issue, s)) {
    const log = await changelog(req, key)
    const res = testResult(issue, log, s)
    const verifies = linked.filter((i) => isRequirement(i, s)).map((i) => ({ key: i.key, summary: i.summary }))
    return { kind: 'test' as const, test: { key, summary: issue.summary, ...res }, verifies }
  }
  return { kind: 'other' as const, settings: { requirementLabel: s.requirementLabel, testLabel: s.testLabel } }
}

resolver.define('issueTrace', async ({ context }) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const key: string | undefined = (context as any)?.extension?.issue?.key
  if (!key) throw new Error('No issue in context.')
  return issueTrace(key)
})

export const handler = resolver.getDefinitions()

/**
 * Rovo action: release readiness for a project (and optional fix version).
 * Returns a compact JSON document the agent can reason over; it never invents issues.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readinessAction(payload: any) {
  const ctxProject = payload?.context?.jira?.projectKey ?? payload?.context?.jira?.issueKey?.split('-')[0]
  const projectKey = String(payload?.projectKey || ctxProject || '').trim().toUpperCase()
  if (!projectKey) return { error: 'Ask the user which Jira project key to check (for example PUMP).' }
  const version = payload?.version ? String(payload.version).trim() : null
  try {
    const r = await runCheck(projectKey, version)
    return {
      scope: r.scope,
      verdict: r.verdict,
      summary: summarize(r),
      requirements: r.requirements.map((q) => ({
        key: q.key,
        summary: q.summary,
        state: q.state,
        approved: q.approved,
        tests: q.tests.map((t) => `${t.key}:${t.result}`),
        openDefects: q.openDefects.map((d) => d.key),
      })),
      findings: r.findings.map((f) => ({ severity: f.severity, check: f.check, issue: f.issueKey, related: f.related, message: f.message, fix: f.fix })),
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/** Rovo / MCP action: the trace of one issue (requirement or test). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function requirementTraceAction(payload: any) {
  const key = String(payload?.issueKey || payload?.context?.jira?.issueKey || '').trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { error: 'Ask the user for the Jira issue key to trace (for example PUMP-3).' }
  try {
    const t = await issueTrace(key)
    if (t.kind === 'requirement') {
      const q = t.trace
      return {
        issue: q.key,
        kind: 'requirement',
        summary: q.summary,
        state: q.state,
        approved: q.approved,
        tests: q.tests.map((x) => ({ key: x.key, result: x.result, recordedAt: x.resultAt ? new Date(x.resultAt).toISOString() : null })),
        openDefects: q.openDefects,
        findings: q.findings.map((f) => ({ severity: f.severity, check: f.check, message: f.message, fix: f.fix })),
      }
    }
    if (t.kind === 'test') {
      return { issue: key, kind: 'test', result: t.test.result, recordedAt: t.test.resultAt ? new Date(t.test.resultAt).toISOString() : null, verifies: t.verifies }
    }
    return { issue: key, kind: 'other', note: `Not a requirement or a test. Requirements carry the "${t.settings.requirementLabel}" label and tests the "${t.settings.testLabel}" label.` }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Trigger on issue updates: when a requirement's summary or description changes and some of its tests
 * passed before the change, comment on the requirement with the tests to re-run. Runs as the app;
 * ignores the app's own events (manifest filter) and repeats a comment only when the stale set changes.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function onIssueUpdated(event: any) {
  try {
    if (!textChanged(changeItems(event?.changelog))) return
    const key: string | undefined = event?.issue?.key
    if (!key) return
    const s = await getSettings(key.split('-')[0])
    if (!s.watchChanges) return
    const req = asApp()
    const t = await issueTrace(key, req)
    if (t.kind !== 'requirement') return
    const changedAt = t.trace.textChangedAt ?? Date.now()
    const stale = staleTests(t.trace.tests, changedAt)
    if (stale.length === 0) return
    const memoKey = `watch:${key}`
    const memo = stale.map((x) => x.key).sort().join(',') + '@' + changedAt
    if ((await kvs.get(memoKey)) === memo) return
    const base = await siteUrl(req)
    const res = await req.requestJira(route`/rest/api/3/issue/${key}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: staleComment(key, stale, changedAt, base) }),
    })
    if (res.ok) await kvs.set(memoKey, memo)
    else console.error(`Tracegate watcher: comment on ${key} failed (${res.status})`)
  } catch (e) {
    console.error('Tracegate watcher failed', e)
  }
}
