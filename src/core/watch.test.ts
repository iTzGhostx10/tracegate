import { describe, expect, it } from 'vitest'
import { changeItems, staleComment, staleTests, textChanged } from './watch'
import type { TestEvidence } from './types'

const T0 = Date.UTC(2026, 11, 10, 9, 0)
const tests: TestEvidence[] = [
  { key: 'P-11', summary: 'Lock test', result: 'PASS', resultAt: T0 - 1000 },
  { key: 'P-12', summary: 'Re-run lock test', result: 'PASS', resultAt: T0 + 1000 },
  { key: 'P-13', summary: 'Failing test', result: 'FAIL', resultAt: T0 - 1000 },
  { key: 'P-14', summary: 'Not run', result: 'NOT_RUN', resultAt: null },
]

describe('requirement watcher', () => {
  it('reacts only to summary or description changes', () => {
    expect(textChanged([{ field: 'Summary' }])).toBe(true)
    expect(textChanged([{ fieldId: 'description' }])).toBe(true)
    expect(textChanged([{ field: 'labels' }, { field: 'status' }])).toBe(false)
    expect(textChanged(undefined)).toBe(false)
  })
  it('flags only tests that passed before the change', () => {
    expect(staleTests(tests, T0).map((t) => t.key)).toEqual(['P-11'])
  })
  it('builds a valid ADF comment with links to the tests', () => {
    const doc = staleComment('P-3', staleTests(tests, T0), T0, 'https://x.atlassian.net')
    expect(doc.type).toBe('doc')
    const json = JSON.stringify(doc)
    expect(json).toContain('https://x.atlassian.net/browse/P-11')
    expect(json).toContain('the text of P-3 changed on 2026-12-10 09:00:00 UTC')
    expect(json).not.toContain('P-12')
  })
})

describe('event changelog shapes', () => {
  it('accepts a list or an object with items', () => {
    expect(changeItems([{ field: 'summary' }])).toEqual([{ field: 'summary' }])
    expect(changeItems({ id: '1', items: [{ fieldId: 'description' }] })).toEqual([{ fieldId: 'description' }])
    expect(changeItems(undefined)).toEqual([])
    expect(textChanged(changeItems({ items: [{ field: 'Summary' }] }))).toBe(true)
  })
})
