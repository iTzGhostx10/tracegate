import { describe, expect, it } from 'vitest'
import { analyze } from './analyze'
import { esc, evidencePage, evidenceTitle } from './evidence'
import { DEFAULT_SETTINGS, type IssueLite } from './types'

const T0 = Date.UTC(2026, 11, 10, 8, 30)
const issue = (key: string, over: Partial<IssueLite>): IssueLite => ({
  key, summary: key, type: 'Task', status: 'To Do', statusCategory: 'new', labels: [], fixVersions: [], links: [], created: T0, ...over,
})

describe('evidence page', () => {
  const req = issue('P-1', { summary: 'Dose < 5 mL & "safe"', labels: ['requirement'], links: [{ key: 'P-2', type: 'Relates' }] })
  const test = issue('P-2', { labels: ['test', 'failed'] })
  const report = analyze({ scope: 'P 1.0', issues: [req, test], linked: {}, changelog: {} }, DEFAULT_SETTINGS, T0)
  const page = evidencePage(report, 'https://example.atlassian.net', 'Ada')

  it('escapes user text', () => {
    expect(esc('<a & "b">')).toBe('&lt;a &amp; &quot;b&quot;&gt;')
    expect(page).toContain('Dose &lt; 5 mL &amp; &quot;safe&quot;')
    expect(page).not.toContain('Dose < 5')
  })
  it('links issues to the Jira site and shows the verdict', () => {
    expect(page).toContain('<a href="https://example.atlassian.net/browse/P-1">P-1</a>')
    expect(page).toContain('<ac:parameter ac:name="title">BLOCKED</ac:parameter>')
    expect(page).toContain('ac:name="warning"')
  })
  it('lists every finding', () => {
    for (const f of report.findings) expect(page).toContain(esc(f.message))
  })
  it('has balanced tables and a dated title', () => {
    expect(page.split('<table>').length).toBe(page.split('</table>').length)
    expect(evidenceTitle(report)).toBe('Release readiness evidence: P 1.0 (2026-12-10 08:30:00 UTC)')
  })
})
