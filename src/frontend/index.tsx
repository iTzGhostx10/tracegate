import React, { useEffect, useState } from 'react'
import ForgeReconciler, {
  Box,
  Button,
  DonutChart,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  ProgressBar,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Toggle,
  xcss,
} from '@forge/react'
import { rovo } from '@forge/bridge'
import type { Report, Settings } from '../core/types'
import { CHECK_LABEL, ResultLozenge, SeverityLozenge, StateLozenge, VERDICT_MESSAGE, call, errorText, fmtDate } from './shared'

interface Init {
  projectKey: string
  versions: { id: string; name: string; released: boolean }[]
  settings: Settings
  siteUrl: string
}

type Option = { label: string; value: string }
const ALL: Option = { label: 'All issues in the project', value: '' }

const statBox = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'border.radius',
  padding: 'space.150',
  minWidth: '140px',
})

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Box xcss={statBox}>
      <Stack space="space.050">
        <Text size="small">{label}</Text>
        <Heading size="large">{value}</Heading>
        {hint ? <Text size="small">{hint}</Text> : null}
      </Stack>
    </Box>
  )
}

function App() {
  const [init, setInit] = useState<Init | null>(null)
  const [version, setVersion] = useState<Option>(ALL)
  const [report, setReport] = useState<Report | null>(null)
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [spaces, setSpaces] = useState<Option[] | null>(null)
  const [space, setSpace] = useState<Option | null>(null)
  const [page, setPage] = useState<{ url: string } | null>(null)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [rovoOn, setRovoOn] = useState(false)

  const link = (key: string) => (init?.siteUrl ? `${init.siteUrl}/browse/${key}` : `/browse/${key}`)
  const IssueLink = ({ k }: { k: string }) => <Link href={link(k)} openNewTab>{k}</Link>

  async function run(v: Option = version) {
    setBusy('check')
    setError(null)
    try {
      const res = await call<{ report: Report; summary: string }>('check', { version: v.value || null })
      setReport(res.report)
      setSummary(res.summary)
      setPage(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    ;(async () => {
      try {
        const data = await call<Init>('init')
        setInit(data)
        setDraft(data.settings)
        const first = data.versions.find((v) => !v.released)
        const start = first ? { label: first.name, value: first.name } : ALL
        setVersion(start)
        await run(start)
      } catch (e) {
        setError(errorText(e))
      }
      rovo.isEnabled().then(setRovoOn).catch(() => setRovoOn(false))
    })()
  }, [])

  async function loadSample() {
    setBusy('sample')
    setError(null)
    try {
      const res = await call<{ created: number; version: string | null; notes: string[] }>('loadSample')
      const fresh = await call<Init>('init')
      setInit(fresh)
      const v = res.version ? { label: res.version, value: res.version } : ALL
      setVersion(v)
      setNotice(`Created ${res.created} sample issues${res.version ? ` in release ${res.version}` : ''}. ${res.notes.join(' ')}`)
      await run(v)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  async function openSpaces() {
    if (spaces) return
    try {
      const list = await call<{ id: string; key: string; name: string }[]>('spaces')
      const opts = list.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }))
      setSpaces(opts)
      setSpace(opts[0] ?? null)
    } catch (e) {
      setError(`Could not list Confluence spaces: ${errorText(e)}`)
      setSpaces([])
    }
  }

  async function publish() {
    if (!space) return
    setBusy('publish')
    setError(null)
    try {
      setPage(await call<{ id: string; url: string }>('publish', { spaceId: space.value, version: version.value || null }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  async function saveSettings() {
    if (!draft) return
    setBusy('settings')
    try {
      const saved = await call<Settings>('saveSettings', { settings: draft })
      setDraft(saved)
      setNotice('Settings saved. Re-running the check.')
      await run()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  function askRovo() {
    const scope = version.value ? `release ${version.value} of project ${init?.projectKey}` : `project ${init?.projectKey}`
    rovo
      .open({
        type: 'forge',
        agentKey: 'tracegate-auditor',
        agentName: 'Release Readiness Auditor',
        prompt: `Is ${scope} ready for release? Explain the gaps and what to do first.`,
      })
      .catch((e) => setError(errorText(e)))
  }

  if (!init && !error) return <Spinner label="Loading Tracegate" />

  const versionOptions: Option[] = [ALL, ...(init?.versions ?? []).map((v) => ({ label: `${v.name}${v.released ? ' (released)' : ''}`, value: v.name }))]
  const r = report
  const msg = r ? VERDICT_MESSAGE[r.verdict] : null
  const pct = r ? Math.round(r.score * 100) : 0
  const states = r
    ? [
        { state: 'Verified', count: r.requirements.filter((q) => q.state === 'VERIFIED').length },
        { state: 'At risk', count: r.requirements.filter((q) => q.state === 'AT_RISK').length },
        { state: 'Blocked', count: r.requirements.filter((q) => q.state === 'BLOCKED').length },
      ].filter((x) => x.count > 0)
    : []

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="xlarge">Release readiness</Heading>
        <Text>
          Is every requirement in this release backed by current, passing test evidence? Tracegate follows the trace links in Jira and shows the gaps an auditor would find.
        </Text>
      </Stack>

      <Inline space="space.150" alignBlock="end" shouldWrap>
        <Box xcss={xcss({ width: '320px' })}>
          <Label labelFor="version">Scope</Label>
          <Select
            inputId="version"
            options={versionOptions}
            value={version}
            onChange={(o: Option) => {
              setVersion(o)
              run(o)
            }}
          />
        </Box>
        <LoadingButton appearance="primary" isLoading={busy === 'check'} onClick={() => run()}>
          Run check
        </LoadingButton>
        {rovoOn ? (
          <Button appearance="discovery" onClick={askRovo}>
            Ask the Rovo auditor
          </Button>
        ) : null}
      </Inline>

      {error ? (
        <SectionMessage appearance="error" title="Tracegate could not finish">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {notice ? (
        <SectionMessage appearance="information">
          <Text>{notice}</Text>
        </SectionMessage>
      ) : null}

      {r && r.verdict === 'EMPTY' ? (
        <EmptyState
          header="No requirements in this scope yet"
          description={`Tracegate treats issues labelled "${draft?.requirementLabel}" (or of type Requirement) as requirements and issues labelled "${draft?.testLabel}" as tests. Link each test to the requirement it verifies, and record results with the "${draft?.passLabels[0]}" or "${draft?.failLabels[0]}" label. To see it in action first, load a sample release: 7 requirements of a medical-device app, with tests, a defect and a requirement that changed after it was tested.`}
          primaryAction={
            <LoadingButton appearance="primary" isLoading={busy === 'sample'} onClick={loadSample}>
              Load sample release
            </LoadingButton>
          }
        />
      ) : null}

      {r && msg && r.verdict !== 'EMPTY' ? (
        <Stack space="space.300">
          <SectionMessage appearance={msg.appearance} title={msg.title}>
            <Text>{summary}</Text>
          </SectionMessage>

          <Inline space="space.200" shouldWrap alignBlock="center">
            <Stat label="Requirements" value={String(r.requirements.length)} hint={r.scope} />
            <Stat label="Fully verified" value={`${pct}%`} hint={`${r.verified} of ${r.requirements.length}`} />
            <Stat label="Blockers" value={String(r.counts.blocker)} hint="untested, failing or defect" />
            <Stat label="Other gaps" value={String(r.counts.high + r.counts.medium + r.counts.low)} hint="stale, not run, approval, untraced" />
            {states.length > 0 ? (
              <Box xcss={xcss({ width: '260px' })}>
                <DonutChart
                  data={states}
                  colorAccessor="state"
                  valueAccessor="count"
                  labelAccessor="state"
                  colorPalette={[
                    { key: 'Verified', value: '#22A06B' },
                    { key: 'At risk', value: '#E2B203' },
                    { key: 'Blocked', value: '#E34935' },
                  ]}
                  width={260}
                  height={180}
                  hideMenu
                />
              </Box>
            ) : null}
          </Inline>
          <ProgressBar value={r.score} appearance={r.verdict === 'READY' ? 'success' : 'default'} ariaLabel="Share of requirements fully verified" />

          <Tabs id="tracegate-tabs">
            <TabList>
              <Tab>{`Gaps (${r.findings.length})`}</Tab>
              <Tab>Trace matrix</Tab>
              <Tab>Evidence pack</Tab>
              <Tab>Settings</Tab>
            </TabList>

            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                {r.findings.length === 0 ? (
                  <Text>No gaps. Every requirement has current, passing evidence and no open defects.</Text>
                ) : (
                  <DynamicTable
                    head={{
                      cells: [
                        { key: 'sev', content: 'Severity' },
                        { key: 'check', content: 'Gap' },
                        { key: 'issue', content: 'Issue' },
                        { key: 'msg', content: 'What we found' },
                        { key: 'fix', content: 'What to do' },
                      ],
                    }}
                    rows={r.findings.map((f, i) => ({
                      key: `f${i}`,
                      cells: [
                        { key: 'sev', content: <SeverityLozenge s={f.severity} /> },
                        { key: 'check', content: <Strong>{CHECK_LABEL[f.check]}</Strong> },
                        { key: 'issue', content: <IssueLink k={f.issueKey} /> },
                        { key: 'msg', content: f.message },
                        { key: 'fix', content: f.fix },
                      ],
                    }))}
                    rowsPerPage={25}
                  />
                )}
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', width: '100%' })}>
                <DynamicTable
                  head={{
                    cells: [
                      { key: 'req', content: 'Requirement' },
                      { key: 'state', content: 'State' },
                      { key: 'appr', content: 'Approved' },
                      { key: 'tests', content: 'Verifying tests' },
                      { key: 'defects', content: 'Open defects' },
                    ],
                  }}
                  rows={[
                    ...r.requirements.map((q) => ({
                      key: q.key,
                      cells: [
                        {
                          key: 'req',
                          content: (
                            <Stack space="space.025">
                              <IssueLink k={q.key} />
                              <Text size="small">{q.summary}</Text>
                            </Stack>
                          ),
                        },
                        { key: 'state', content: <StateLozenge s={q.state} /> },
                        { key: 'appr', content: q.approved ? 'Yes' : 'No' },
                        {
                          key: 'tests',
                          content: q.tests.length ? (
                            <Stack space="space.050">
                              {q.tests.map((t) => (
                                <Inline key={t.key} space="space.075" alignBlock="center">
                                  <IssueLink k={t.key} />
                                  <ResultLozenge r={t.result} />
                                  {t.resultAt ? <Text size="small">{fmtDate(t.resultAt)}</Text> : null}
                                </Inline>
                              ))}
                            </Stack>
                          ) : (
                            <Text>none</Text>
                          ),
                        },
                        {
                          key: 'defects',
                          content: q.openDefects.length ? (
                            <Inline space="space.075">{q.openDefects.map((d) => <IssueLink key={d.key} k={d.key} />)}</Inline>
                          ) : (
                            '-'
                          ),
                        },
                      ],
                    })),
                    ...r.orphanTests.map((t) => ({
                      key: `orphan-${t.key}`,
                      cells: [
                        { key: 'req', content: <Text size="small">(no requirement)</Text> },
                        { key: 'state', content: <SeverityLozenge s="low" /> },
                        { key: 'appr', content: '-' },
                        {
                          key: 'tests',
                          content: (
                            <Inline space="space.075" alignBlock="center">
                              <IssueLink k={t.key} />
                              <ResultLozenge r={t.result} />
                            </Inline>
                          ),
                        },
                        { key: 'defects', content: '-' },
                      ],
                    })),
                  ]}
                  rowsPerPage={50}
                />
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200' })}>
                <Stack space="space.200">
                  <Text>
                    Publish a dated snapshot of this check to Confluence: verdict, trace matrix, open gaps, method and a sign-off table. Auditors get one page; Jira stays the source of truth.
                  </Text>
                  {spaces === null ? (
                    <Button onClick={openSpaces}>Choose a Confluence space</Button>
                  ) : spaces.length === 0 ? (
                    <Text>No Confluence spaces are available to you on this site.</Text>
                  ) : (
                    <Inline space="space.150" alignBlock="end" shouldWrap>
                      <Box xcss={xcss({ width: '320px' })}>
                        <Label labelFor="space">Confluence space</Label>
                        <Select inputId="space" options={spaces} value={space} onChange={(o: Option) => setSpace(o)} />
                      </Box>
                      <LoadingButton appearance="primary" isLoading={busy === 'publish'} onClick={publish}>
                        Publish evidence pack
                      </LoadingButton>
                    </Inline>
                  )}
                  {page ? (
                    <SectionMessage appearance="success" title="Evidence pack published">
                      {page.url ? <Link href={page.url} openNewTab>Open the page in Confluence</Link> : <Text>The page was created.</Text>}
                    </SectionMessage>
                  ) : null}
                </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={xcss({ paddingTop: 'space.200', maxWidth: '640px' })}>
                {draft ? (
                  <Stack space="space.150">
                    <Text>How Tracegate recognises requirements, tests and results in this project. Lists are comma-separated.</Text>
                    {(
                      [
                        ['requirementLabel', 'Requirement label'],
                        ['requirementTypes', 'Requirement issue types'],
                        ['testLabel', 'Test label'],
                        ['testTypes', 'Test issue types'],
                        ['passLabels', 'Pass labels'],
                        ['failLabels', 'Fail labels'],
                        ['defectTypes', 'Defect issue types'],
                        ['approvalLabel', 'Approval label'],
                      ] as [keyof Settings, string][]
                    ).map(([k, label]) => (
                      <Stack key={k} space="space.050">
                        <Label labelFor={k}>{label}</Label>
                        <Textfield
                          id={k}
                          value={Array.isArray(draft[k]) ? (draft[k] as string[]).join(', ') : String(draft[k])}
                          onChange={(e) => {
                            const v = String(e.target.value ?? '')
                            setDraft({ ...draft, [k]: Array.isArray(draft[k]) ? v.split(',').map((x) => x.trim()) : v })
                          }}
                        />
                      </Stack>
                    ))}
                    <Toggle
                      id="approval"
                      label="Require approval"
                      isChecked={draft.requireApproval}
                      onChange={() => setDraft({ ...draft, requireApproval: !draft.requireApproval })}
                    />
                    <Text size="small">Require approval: a requirement counts as verified only when it is Done, in an "Approved" status, or carries the approval label.</Text>
                    <Toggle
                      id="watch"
                      label="Watch requirement changes"
                      isChecked={draft.watchChanges}
                      onChange={() => setDraft({ ...draft, watchChanges: !draft.watchChanges })}
                    />
                    <Text size="small">Watch requirement changes: when someone edits a requirement whose tests already passed, Tracegate comments on it with the tests to re-run.</Text>
                    <Inline>
                      <LoadingButton appearance="primary" isLoading={busy === 'settings'} onClick={saveSettings}>
                        Save settings
                      </LoadingButton>
                    </Inline>
                  </Stack>
                ) : null}
              </Box>
            </TabPanel>
          </Tabs>
        </Stack>
      ) : null}
    </Stack>
  )
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
