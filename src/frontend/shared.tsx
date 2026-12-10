import React from 'react'
import { Lozenge } from '@forge/react'
import { invoke } from '@forge/bridge'
import type { ReqState, Result, Severity, Verdict } from '../core/types'

type Appearance = 'success' | 'removed' | 'moved' | 'inprogress' | 'default' | 'new'

const SEV: Record<Severity, Appearance> = { blocker: 'removed', high: 'moved', medium: 'inprogress', low: 'default' }
const RES: Record<Result, Appearance> = { PASS: 'success', FAIL: 'removed', NOT_RUN: 'default' }
const STATE: Record<ReqState, Appearance> = { VERIFIED: 'success', AT_RISK: 'moved', BLOCKED: 'removed' }

export const SeverityLozenge = ({ s }: { s: Severity }) => <Lozenge appearance={SEV[s]} isBold={s === 'blocker'}>{s}</Lozenge>
export const ResultLozenge = ({ r }: { r: Result }) => <Lozenge appearance={RES[r]}>{r === 'NOT_RUN' ? 'not run' : r.toLowerCase()}</Lozenge>
export const StateLozenge = ({ s }: { s: ReqState }) => <Lozenge appearance={STATE[s]} isBold>{s === 'AT_RISK' ? 'at risk' : s.toLowerCase()}</Lozenge>

export const VERDICT_MESSAGE: Record<Verdict, { appearance: 'success' | 'warning' | 'error' | 'information'; title: string }> = {
  READY: { appearance: 'success', title: 'Ready to release' },
  AT_RISK: { appearance: 'warning', title: 'At risk: evidence gaps to close' },
  BLOCKED: { appearance: 'error', title: 'Blocked: this release is not audit-ready' },
  EMPTY: { appearance: 'information', title: 'No requirements found' },
}

export const CHECK_LABEL: Record<string, string> = {
  UNTESTED: 'No verifying test',
  FAILED: 'Failing test',
  OPEN_DEFECT: 'Open defect',
  STALE: 'Stale evidence',
  NOT_RUN: 'Test not run',
  NOT_APPROVED: 'Not approved',
  ORPHAN_TEST: 'Untraced test',
}

export function fmtDate(ms: number | null): string {
  if (!ms) return ''
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === 'string' ? e : 'Something went wrong.'
}

/** Typed resolver call (the bridge only adds metadata when asked for it). */
export async function call<T>(fn: string, payload?: Record<string, unknown>): Promise<T> {
  return (await invoke(fn, payload)) as T
}
