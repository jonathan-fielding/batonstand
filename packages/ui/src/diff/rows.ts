import type { DiffHunk } from '@batonstand/protocol'

/** A patch's lines as the diff view lays them out. */

export interface DiffLine {
  kind: 'context' | 'added' | 'removed'
  /** Line numbers in the old and new file; absent on the side that lacks the line. */
  old?: number
  new?: number
  text: string
  /** The file ends here without a final newline. */
  noNewline?: boolean
}

export interface DiffSection {
  /** `@@ −12,7 +12,7 @@`, with the enclosing function when git names it. */
  header: string
  lines: DiffLine[]
}

export function diffSections(hunks: readonly DiffHunk[]): DiffSection[] {
  return hunks.map((hunk) => {
    let oldNumber = hunk.oldStart
    let newNumber = hunk.newStart
    const lines: DiffLine[] = []
    for (const raw of hunk.lines) {
      const sign = raw[0]
      const text = raw.slice(1)
      if (sign === '\\') {
        const last = lines.at(-1)
        if (last) last.noNewline = true
      } else if (sign === '+') lines.push({ kind: 'added', new: newNumber++, text })
      else if (sign === '-') lines.push({ kind: 'removed', old: oldNumber++, text })
      else lines.push({ kind: 'context', old: oldNumber++, new: newNumber++, text })
    }
    const range = (start: number, count: number) => `${start},${count}`
    return {
      header: [
        `@@ −${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@`,
        hunk.section,
      ]
        .filter(Boolean)
        .join(' '),
      lines,
    }
  })
}

/** The key of a line on one side: where a comment can sit. */
export const lineKey = (side: 'old' | 'new', line: number) => `${side}:${line}`

/** The keys of a line's sides. */
export const keysOf = (line: DiffLine) => [
  ...(line.old === undefined ? [] : [lineKey('old', line.old)]),
  ...(line.new === undefined ? [] : [lineKey('new', line.new)]),
]

/** Every line the diff shows, by side. */
export const shownLines = (hunks: readonly DiffHunk[]): Set<string> =>
  new Set(diffSections(hunks).flatMap((section) => section.lines.flatMap(keysOf)))

export interface SplitRow {
  left?: DiffLine
  right?: DiffLine
}

/** Side by side: unchanged lines on both, and each run of removals next to what replaced it. */
export function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let removed: DiffLine[] = []
  let added: DiffLine[] = []
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i], right: added[i] })
    }
    removed = []
    added = []
  }
  for (const line of lines) {
    if (line.kind === 'context') {
      flush()
      rows.push({ left: line, right: line })
    } else if (line.kind === 'added') added.push(line)
    else {
      if (added.length > 0) flush()
      removed.push(line)
    }
  }
  flush()
  return rows
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
  return chunks
}

/** More lines than this, or a longer line, and highlighting isn't worth the wait. */
export const MAX_HIGHLIGHTED_LINES = 20_000
export const MAX_HIGHLIGHTED_LINE = 2000

export interface HighlightJob {
  /** The code of one side of a section. */
  text: string[]
  /** The line each of those colours, or undefined when another job colours it. */
  targets: (DiffLine | undefined)[]
}

/**
 * What to highlight: each section's new side, which colours its unchanged and added lines, and
 * the old side where lines were removed. Each side is read as continuous code.
 */
export function highlightJobs(sections: readonly DiffSection[]): HighlightJob[] {
  let total = 0
  const jobs: HighlightJob[] = []
  for (const { lines } of sections) {
    total += lines.length
    if (total > MAX_HIGHLIGHTED_LINES) break
    if (lines.some((line) => line.text.length > MAX_HIGHLIGHTED_LINE)) continue
    const side = (without: 'added' | 'removed', colours: (line: DiffLine) => boolean) => {
      const shown = lines.filter((line) => line.kind !== without)
      if (!shown.some(colours)) return
      jobs.push({
        text: shown.map((line) => line.text),
        targets: shown.map((line) => (colours(line) ? line : undefined)),
      })
    }
    side('removed', () => true)
    side('added', (line) => line.kind === 'removed')
  }
  return jobs
}
