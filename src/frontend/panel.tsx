import React, { useEffect, useState } from 'react'
import ForgeReconciler, { Inline, Link, SectionMessage, Spinner, Stack, Strong, Text, useProductContext } from '@forge/react'
import type { RequirementTrace, Result } from '../core/types'
import { CHECK_LABEL, ResultLozenge, SeverityLozenge, StateLozenge, call, errorText, fmtDate } from './shared'

type Trace =
  | { kind: 'requirement'; trace: RequirementTrace }
  | { kind: 'test'; test: { key: string; summary: string; result: Result; resultAt: number | null }; verifies: { key: string; summary: string }[] }
  | { kind: 'other'; settings: { requirementLabel: string; testLabel: string } }

function Panel() {
  const ctx = useProductContext()
  const [data, setData] = useState<Trace | null>(null)
  const [error, setError] = useState<string | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const site = (ctx as any)?.siteUrl ?? ''
  const IssueLink = ({ k }: { k: string }) => <Link href={`${site}/browse/${k}`}>{k}</Link>

  useEffect(() => {
    call<Trace>('issueTrace').then(setData).catch((e) => setError(errorText(e)))
  }, [])

  if (error) return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>
  if (!data) return <Spinner label="Tracing" />

  if (data.kind === 'other') {
    return (
      <Text>
        Not a requirement or a test. Add the "{data.settings.requirementLabel}" or "{data.settings.testLabel}" label to trace it, and link tests to the requirements they verify.
      </Text>
    )
  }

  if (data.kind === 'test') {
    const t = data.test
    return (
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Strong>Result</Strong>
          <ResultLozenge r={t.result} />
          {t.resultAt ? <Text size="small">recorded {fmtDate(t.resultAt)} UTC</Text> : null}
        </Inline>
        <Text>{data.verifies.length ? 'Evidence for:' : 'Not linked to any requirement, so it is not evidence for anything yet.'}</Text>
        {data.verifies.map((q) => (
          <Inline key={q.key} space="space.100">
            <IssueLink k={q.key} />
            <Text>{q.summary}</Text>
          </Inline>
        ))}
      </Stack>
    )
  }

  const q = data.trace
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Strong>Verification</Strong>
        <StateLozenge s={q.state} />
        <Text size="small">{q.approved ? 'approved' : 'not approved'}</Text>
      </Inline>
      <Stack space="space.050">
        <Strong>Tests</Strong>
        {q.tests.length === 0 ? <Text>No linked test.</Text> : null}
        {q.tests.map((t) => (
          <Inline key={t.key} space="space.100" alignBlock="center">
            <IssueLink k={t.key} />
            <ResultLozenge r={t.result} />
            <Text size="small">{t.summary}</Text>
          </Inline>
        ))}
      </Stack>
      {q.openDefects.length ? (
        <Stack space="space.050">
          <Strong>Open defects</Strong>
          {q.openDefects.map((d) => (
            <Inline key={d.key} space="space.100">
              <IssueLink k={d.key} />
              <Text size="small">{d.summary}</Text>
            </Inline>
          ))}
        </Stack>
      ) : null}
      {q.findings.map((f, i) => (
        <SectionMessage key={i} appearance={f.severity === 'blocker' ? 'error' : 'warning'} title={CHECK_LABEL[f.check]}>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <SeverityLozenge s={f.severity} />
              <Text>{f.message}</Text>
            </Inline>
            <Text size="small">{f.fix}</Text>
          </Stack>
        </SectionMessage>
      ))}
    </Stack>
  )
}

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
)
