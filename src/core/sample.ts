/**
 * Sample data: release 2.4.0 of an infusion-pump companion app (an IEC 62304-style medical device
 * software project). Every Tracegate check fires exactly once or twice, so a judge or a new user can
 * see the whole product in one click.
 */

export type SampleKind = 'requirement' | 'test' | 'defect'

export interface SampleIssue {
  ref: string
  kind: SampleKind
  summary: string
  description: string
  labels: string[]
  /** Refs of issues this one is linked to (created as "Relates", or "Blocks" for defects). */
  links: string[]
  /** Result label added after creation, so the changelog records when the test was run. */
  result?: 'passed' | 'failed'
  /** New requirement text applied after the tests ran (makes the evidence stale). */
  revise?: { summary?: string; description?: string }
}

export const SAMPLE_VERSION = '2.4.0'

export const SAMPLE: SampleIssue[] = [
  {
    ref: 'R1',
    kind: 'requirement',
    summary: 'Raise an audible alarm when occlusion pressure exceeds the configured threshold',
    description: 'SRS-012. The pump shall raise an audible and visual alarm within 2 s when downstream occlusion pressure exceeds the threshold set by the clinician.',
    labels: ['requirement', 'approved', 'safety'],
    links: [],
  },
  {
    ref: 'R2',
    kind: 'requirement',
    summary: 'Round calculated doses to 0.1 mL',
    description: 'SRS-019. Calculated infusion volumes shall be rounded half-up to 0.1 mL before display and delivery.',
    labels: ['requirement', 'approved'],
    links: [],
  },
  {
    ref: 'R3',
    kind: 'requirement',
    summary: 'Lock the screen after 60 s of inactivity',
    description: 'SRS-024. The companion app shall lock after 60 seconds without user interaction.',
    labels: ['requirement', 'approved', 'security'],
    links: [],
    revise: {
      summary: 'Lock the screen after 30 s of inactivity',
      description: 'SRS-024 rev B (risk review RR-7). The companion app shall lock after 30 seconds without user interaction.',
    },
  },
  {
    ref: 'R4',
    kind: 'requirement',
    summary: 'Record every dose change in the audit log with the user ID',
    description: 'SRS-031. Each change to a programmed dose shall be written to the audit log with timestamp, old value, new value and user ID.',
    labels: ['requirement', 'approved', 'traceability'],
    links: [],
  },
  {
    ref: 'R5',
    kind: 'requirement',
    summary: 'Warn the user when the pump battery drops below 20%',
    description: 'SRS-036. A low-battery warning shall be shown when the pump battery level drops below 20%.',
    labels: ['requirement', 'approved', 'safety'],
    links: [],
  },
  {
    ref: 'R6',
    kind: 'requirement',
    summary: 'Show flow rates in mL/h on every screen',
    description: 'SRS-040. All screens that show a flow rate shall use mL/h with one decimal place.',
    labels: ['requirement'],
    links: [],
  },
  {
    ref: 'R7',
    kind: 'requirement',
    summary: 'Export the therapy report as PDF',
    description: 'SRS-044. Clinicians shall be able to export the therapy report for a patient as a PDF document.',
    labels: ['requirement', 'approved'],
    links: [],
  },
  { ref: 'T1', kind: 'test', summary: 'TC-101 Occlusion alarm fires within 2 s at threshold + 5%', description: 'Bench test with pressure simulator.', labels: ['test'], links: ['R1'], result: 'passed' },
  { ref: 'T2', kind: 'test', summary: 'TC-118 Dose rounding: 2.25 mL displays as 2.3 mL', description: 'Unit and UI test.', labels: ['test'], links: ['R2'], result: 'passed' },
  { ref: 'T3', kind: 'test', summary: 'TC-119 Dose rounding at boundaries (0.05, 9.95 mL)', description: 'Boundary-value test.', labels: ['test'], links: ['R2'], result: 'passed' },
  { ref: 'T4', kind: 'test', summary: 'TC-130 Screen locks after inactivity timeout', description: 'Timed UI test, run with the 60 s timeout.', labels: ['test'], links: ['R3'], result: 'passed' },
  { ref: 'T5', kind: 'test', summary: 'TC-142 Audit log entry contains user ID for dose edits', description: 'Integration test against the audit service.', labels: ['test'], links: ['R4'], result: 'failed' },
  { ref: 'T6', kind: 'test', summary: 'TC-150 Units shown as mL/h on all flow-rate screens', description: 'Visual inspection checklist.', labels: ['test'], links: ['R6'] },
  { ref: 'T7', kind: 'test', summary: 'TC-161 PDF export contains all therapy events', description: 'End-to-end export test.', labels: ['test'], links: ['R7'], result: 'passed' },
  { ref: 'T8', kind: 'test', summary: 'TC-170 Smoke test: app starts on Android 15', description: 'Release smoke test.', labels: ['test'], links: [], result: 'passed' },
  {
    ref: 'B1',
    kind: 'defect',
    summary: 'PDF export truncates long patient names',
    description: 'Names longer than 40 characters are cut off in the exported report header.',
    labels: ['defect'],
    links: ['R7'],
  },
]
