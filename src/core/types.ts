/** Plain data model shared by the Jira adapter, the analysis and the UI. No Forge imports here. */

export interface LinkedRef {
  key: string
  /** Link type name as shown in Jira, e.g. "Relates" or "Blocks". */
  type: string
}

export interface IssueLite {
  /** Numeric Jira id as a string (empty in tests that do not need it). */
  id?: string
  key: string
  summary: string
  /** Issue type name, e.g. "Story", "Task", "Bug". */
  type: string
  status: string
  /** Jira status category key: "new" | "indeterminate" | "done". */
  statusCategory: string
  labels: string[]
  fixVersions: string[]
  links: LinkedRef[]
  /** Epoch milliseconds. */
  created: number
}

/** One field change from the Jira changelog. */
export interface ChangeEvent {
  /** Epoch milliseconds. */
  at: number
  field: string
  from: string | null
  to: string | null
}

export interface Settings {
  /** Label that marks an issue as a requirement (case-insensitive). */
  requirementLabel: string
  /** Issue type names that are always requirements. */
  requirementTypes: string[]
  testLabel: string
  testTypes: string[]
  /** Issue type names treated as defects. */
  defectTypes: string[]
  defectLabel: string
  passLabels: string[]
  failLabels: string[]
  /** Label that records approval of a requirement. Done status also counts as approved. */
  approvalLabel: string
  requireApproval: boolean
  /** Comment on a requirement when an edit makes its passing evidence stale. */
  watchChanges: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  requirementLabel: 'requirement',
  requirementTypes: ['Requirement'],
  testLabel: 'test',
  testTypes: ['Test', 'Test Case'],
  defectTypes: ['Bug', 'Defect'],
  defectLabel: 'defect',
  passLabels: ['passed', 'test-passed', 'pass'],
  failLabels: ['failed', 'test-failed', 'fail'],
  approvalLabel: 'approved',
  requireApproval: true,
  watchChanges: true,
}

export type Result = 'PASS' | 'FAIL' | 'NOT_RUN'

export type Severity = 'blocker' | 'high' | 'medium' | 'low'

export type CheckId = 'UNTESTED' | 'FAILED' | 'OPEN_DEFECT' | 'STALE' | 'NOT_RUN' | 'NOT_APPROVED' | 'ORPHAN_TEST'

export interface Finding {
  check: CheckId
  severity: Severity
  /** The issue the finding is about (requirement, or test for orphan tests). */
  issueKey: string
  /** Other issues involved, e.g. the failing test. */
  related: string[]
  message: string
  fix: string
}

export interface TestEvidence {
  key: string
  summary: string
  result: Result
  /** When the current result was recorded (epoch ms), if known. */
  resultAt: number | null
}

export type ReqState = 'VERIFIED' | 'AT_RISK' | 'BLOCKED'

export interface RequirementTrace {
  key: string
  summary: string
  status: string
  approved: boolean
  /** Last change to the requirement text (summary or description), epoch ms, if any after creation. */
  textChangedAt: number | null
  tests: TestEvidence[]
  openDefects: { key: string; summary: string }[]
  state: ReqState
  findings: Finding[]
}

export type Verdict = 'READY' | 'AT_RISK' | 'BLOCKED' | 'EMPTY'

export interface Report {
  scope: string
  generatedAt: number
  verdict: Verdict
  requirements: RequirementTrace[]
  orphanTests: TestEvidence[]
  findings: Finding[]
  counts: Record<Severity, number>
  verified: number
  /** verified / requirements, 0..1. */
  score: number
}

/** Everything the analysis needs, fetched by the Jira adapter. */
export interface ScopeData {
  scope: string
  /** Issues in scope (project, optionally one fix version). */
  issues: IssueLite[]
  /** Issues linked from scope issues but outside the scope, by key. */
  linked: Record<string, IssueLite>
  /** Changelog per issue key (only for requirements and tests). */
  changelog: Record<string, ChangeEvent[]>
}
