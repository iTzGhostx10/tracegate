/** Pure helpers for the requirement-change watcher (Forge trigger on issue updates). */
import { fmtDate } from './analyze'
import type { TestEvidence } from './types'

export interface ChangeItem {
  field?: string
  fieldId?: string
}

/** The changelog items of an issue-updated event, whether the event carries a list or {items: [...]}. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function changeItems(changelog: any): ChangeItem[] {
  if (Array.isArray(changelog)) return changelog
  if (changelog && Array.isArray(changelog.items)) return changelog.items
  return []
}

/** True when an issue update changed the requirement text (summary or description). */
export function textChanged(items: ChangeItem[] | undefined): boolean {
  return (items ?? []).some((i) => {
    const f = String(i.fieldId ?? i.field ?? '').toLowerCase()
    return f === 'summary' || f === 'description'
  })
}

/** Tests whose passing result predates the change, so their evidence no longer covers the new text. */
export function staleTests(tests: TestEvidence[], changedAt: number): TestEvidence[] {
  return tests.filter((t) => t.result === 'PASS' && t.resultAt !== null && t.resultAt < changedAt)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Adf = any

/** ADF comment that tells the team which tests to re-run. */
export function staleComment(reqKey: string, tests: TestEvidence[], changedAt: number, site: string): Adf {
  const text = (t: string, marks?: Adf[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) })
  const link = (key: string) => text(key, [{ type: 'link', attrs: { href: `${site}/browse/${key}` } }])
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'panel',
        attrs: { panelType: 'warning' },
        content: [
          {
            type: 'paragraph',
            content: [
              text('Tracegate: ', [{ type: 'strong' }]),
              text(`the text of ${reqKey} changed on ${fmtDate(changedAt)}. The passing evidence below was recorded before that change, so it no longer covers this requirement:`),
            ],
          },
          {
            type: 'bulletList',
            content: tests.map((t) => ({
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [link(t.key), text(` ${t.summary} (passed ${t.resultAt ? fmtDate(t.resultAt) : 'earlier'})`)],
                },
              ],
            })),
          },
          { type: 'paragraph', content: [text('Re-run these tests against the current text and record the new results.')] },
        ],
      },
    ],
  }
}
