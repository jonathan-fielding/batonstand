import { describe, expect, it } from 'vitest'
import { highlightInBatches, type Token } from '../transcript/highlight.ts'
import { chunk, diffSections, highlightJobs, MAX_HIGHLIGHTED_LINES, splitRows } from './rows.ts'

const hunk = (lines: string[], start = 10) => ({
  oldStart: start,
  oldLines: lines.filter((l) => l[0] === ' ' || l[0] === '-').length,
  newStart: start,
  newLines: lines.filter((l) => l[0] === ' ' || l[0] === '+').length,
  section: 'function f()',
  lines,
})

describe('laying out a diff', () => {
  it('numbers each side, and notes a missing final newline', () => {
    const [section] = diffSections([
      hunk([' a', '-b', '+B', '+B2', ' c', '-d', '\\ No newline at end of file', '+d']),
    ])
    expect(section?.header).toBe('@@ −10,4 +10,5 @@ function f()')
    expect(section?.lines.map((l) => [l.kind, l.old, l.new, l.text])).toEqual([
      ['context', 10, 10, 'a'],
      ['removed', 11, undefined, 'b'],
      ['added', undefined, 11, 'B'],
      ['added', undefined, 12, 'B2'],
      ['context', 12, 13, 'c'],
      ['removed', 13, undefined, 'd'],
      ['added', undefined, 14, 'd'],
    ])
    expect(section?.lines.map((l) => l.noNewline ?? false)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      false,
    ])
  })

  it('puts removals beside their replacements', () => {
    const [section] = diffSections([hunk([' a', '-b', '-c', '+B', ' d', '+e', '-f', '+F'])])
    const rows = splitRows(section?.lines ?? [])
    expect(rows.map((r) => [r.left?.text ?? '', r.right?.text ?? ''])).toEqual([
      ['a', 'a'],
      ['b', 'B'],
      ['c', ''],
      ['d', 'd'],
      ['', 'e'],
      ['f', 'F'],
    ])
  })

  it('cuts rows into pieces', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
  })

  it('highlights each side as continuous code, colouring every line once', () => {
    const sections = diffSections([hunk([' a', '-b', '+B', ' c']), hunk(['+only added'], 40)])
    const jobs = highlightJobs(sections)
    expect(jobs.map((j) => [j.text, j.targets.map((t) => t?.text)])).toEqual([
      [
        ['a', 'B', 'c'],
        ['a', 'B', 'c'],
      ],
      [
        ['a', 'b', 'c'],
        [undefined, 'b', undefined],
      ],
      [['only added'], ['only added']],
    ])
  })

  it('doesn’t highlight enormous diffs or lines', () => {
    const many = Array.from({ length: MAX_HIGHLIGHTED_LINES + 1 }, () => '+x')
    expect(highlightJobs(diffSections([hunk(many)]))).toEqual([])
    expect(highlightJobs(diffSections([hunk([`+${'x'.repeat(3000)}`])]))).toEqual([])
  })

  it('carries the highlighter’s state from batch to batch', async () => {
    // A comment opened in the first batch still colours the lines of the third.
    const lines = ['/*', ...Array.from({ length: 250 }, () => 'const x = 1\r'), '*/']
    const out: Token[][] = []
    await highlightInBatches(lines, 'typescript', (start, tokens) =>
      out.splice(start, tokens.length, ...tokens),
    )
    expect(out).toHaveLength(lines.length)
    expect(out[220]).toHaveLength(1)
    expect(out[220]?.[0]?.color).toBe(out[0]?.[0]?.color)
  }, 20_000)
})
