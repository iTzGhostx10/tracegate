/**
 * Creates the sample release (see core/sample.ts) in a project, through the user's own permissions.
 * Order matters: tests get their result labels first and R3 is revised afterwards, so the
 * changelog shows real, ordered timestamps and the "stale evidence" check fires on real data.
 */
import api, { route } from '@forge/api'
import { SAMPLE, SAMPLE_VERSION } from './core/sample'
import { pool, type Requester } from './jira'

const adf = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })

async function call(req: Requester, path: ReturnType<typeof route>, method: string, body?: unknown) {
  const res = await req.requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : {} }
}

/** Map sample refs to created keys, skipping the elements Jira reported as failed. */
export function alignKeys(refs: string[], createdKeys: string[], failed: Set<number>): Record<string, string> {
  const keys: Record<string, string> = {}
  let next = 0
  refs.forEach((ref, i) => {
    if (failed.has(i)) return
    const key = createdKeys[next++]
    if (key) keys[ref] = key
  })
  return keys
}

export interface SampleResult {
  created: number
  version: string | null
  keys: Record<string, string>
  notes: string[]
}

export async function loadSample(req: Requester, projectKey: string): Promise<SampleResult> {
  const notes: string[] = []
  const project = await call(req, route`/rest/api/3/project/${projectKey}`, 'GET')
  if (!project.ok) throw new Error(`Cannot read project ${projectKey} (${project.status}).`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // Standard work types only: no sub-tasks and no epics (hierarchy level 1), which need extra fields.
  const types: { id: string; name: string }[] = (project.data.issueTypes ?? []).filter(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (t: any) => !t.subtask && (t.hierarchyLevel ?? 0) === 0 && t.name.toLowerCase() !== 'epic'
  )
  // Type names are localised (a Spanish site has Historia, Tarea, Error), so try the common ones in order.
  // The sample marks every issue with a label as well, so the analysis never depends on these names.
  const pick = (...names: string[]) => names.map((n) => types.find((t) => t.name.toLowerCase() === n.toLowerCase())).find(Boolean) ?? types[0]
  const reqType = pick('Requirement', 'Story', 'Historia', 'Task', 'Tarea')
  const testType = pick('Test', 'Test Case', 'Task', 'Tarea', 'Story', 'Historia')
  const bugType = pick('Bug', 'Defect', 'Error', 'Fallo', 'Task', 'Tarea')
  if (!reqType) throw new Error('This project has no issue types the app can use.')

  // A fix version, when the project supports versions.
  let versionId: string | null = null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing = await call(req, route`/rest/api/3/project/${projectKey}/versions`, 'GET')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const found = existing.ok ? (existing.data as any[]).find((v) => v.name === SAMPLE_VERSION) : null
  if (found) versionId = String(found.id)
  else {
    // Creating a release needs project-admin rights (and a scope this app does not ask for). Forge throws
    // when a user call is refused, so never let this optional step block the sample.
    const noRelease = `Could not create release ${SAMPLE_VERSION}, so the sample uses the whole project as its scope. To try release scoping, create a release named ${SAMPLE_VERSION} and load the sample again.`
    try {
      const v = await call(req, route`/rest/api/3/version`, 'POST', { name: SAMPLE_VERSION, projectId: Number(project.data.id), description: 'Tracegate sample release' })
      if (v.ok) versionId = String(v.data.id)
      else notes.push(noRelease)
    } catch {
      notes.push(noRelease)
    }
  }

  const issueUpdates = (withVersion: boolean) =>
    SAMPLE.map((s) => ({
      fields: {
        project: { key: projectKey },
        summary: s.summary,
        issuetype: { id: (s.kind === 'requirement' ? reqType : s.kind === 'test' ? testType : bugType).id },
        labels: s.labels,
        description: adf(s.description),
        ...(withVersion && versionId ? { fixVersions: [{ id: versionId }] } : {}),
      },
    }))
  let bulk = await call(req, route`/rest/api/3/issue/bulk`, 'POST', { issueUpdates: issueUpdates(true) })
  if (versionId && !bulk.data.issues?.length && JSON.stringify(bulk.data).includes('fixVersions')) {
    // Team-managed projects without the Releases feature reject fixVersions: use the whole project instead.
    notes.push('This project does not accept fix versions on new issues, so the sample uses the whole project as its scope.')
    versionId = null
    bulk = await call(req, route`/rest/api/3/issue/bulk`, 'POST', { issueUpdates: issueUpdates(false) })
  }
  if (!bulk.ok && !bulk.data.issues?.length) throw new Error(`Could not create the sample issues (${bulk.status}): ${JSON.stringify(bulk.data).slice(0, 300)}`)
  const created: { key: string }[] = bulk.data.issues ?? []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (bulk.data.errors?.length) notes.push(`${bulk.data.errors.length} sample issue(s) could not be created: ${bulk.data.errors.map((e: any) => JSON.stringify(e.elementErrors?.errors ?? e)).join('; ').slice(0, 300)}`)
  // Created issues come back in request order, without the failed ones.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const failed = new Set<number>((bulk.data.errors ?? []).map((e: any) => Number(e.failedElementNumber)))
  const keys = alignKeys(SAMPLE.map((s) => s.ref), created.map((c) => c.key), failed)

  // Trace links. Defects "block" the requirement when that link type exists.
  const links = SAMPLE.flatMap((s) => s.links.filter((t) => keys[t] && keys[s.ref]).map((t) => ({ from: keys[s.ref], to: keys[t], defect: s.kind === 'defect' })))
  await pool(links, 4, async (l) => {
    const type = l.defect ? 'Blocks' : 'Relates'
    let r = await call(req, route`/rest/api/3/issueLink`, 'POST', { type: { name: type }, outwardIssue: { key: l.from }, inwardIssue: { key: l.to } })
    if (!r.ok && l.defect) r = await call(req, route`/rest/api/3/issueLink`, 'POST', { type: { name: 'Relates' }, outwardIssue: { key: l.from }, inwardIssue: { key: l.to } })
    if (!r.ok) notes.push(`Link ${l.from} → ${l.to} failed (${r.status}).`)
  })

  // Record test results, then revise the requirement text afterwards.
  await pool(SAMPLE.filter((s) => s.result && keys[s.ref]), 4, (s) =>
    call(req, route`/rest/api/3/issue/${keys[s.ref]}`, 'PUT', { update: { labels: [{ add: s.result }] } }),
  )
  await new Promise((r) => setTimeout(r, 1500))
  for (const s of SAMPLE.filter((x) => x.revise && keys[x.ref])) {
    const fields: Record<string, unknown> = {}
    if (s.revise?.summary) fields.summary = s.revise.summary
    if (s.revise?.description) fields.description = adf(s.revise.description)
    await call(req, route`/rest/api/3/issue/${keys[s.ref]}`, 'PUT', { fields })
  }
  return { created: created.length, version: versionId ? SAMPLE_VERSION : null, keys, notes }
}
