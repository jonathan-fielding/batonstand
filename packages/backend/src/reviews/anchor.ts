import type { LineRange } from '@batonstand/protocol'

/** Finding a comment's lines again after the file has changed. */

/** How many lines either side of a comment are remembered. */
export const CONTEXT_LINES = 3

export interface Anchor extends LineRange {
  code: readonly string[]
  contextBefore: readonly string[]
  contextAfter: readonly string[]
}

/** What to remember about the lines `startLine`–`endLine` (from 1); undefined if absent. */
export function takeAnchor(lines: readonly string[], range: LineRange): Anchor | undefined {
  const { startLine, endLine } = range
  if (startLine < 1 || endLine < startLine || endLine > lines.length) return undefined
  return {
    startLine,
    endLine,
    code: lines.slice(startLine - 1, endLine),
    contextBefore: lines.slice(Math.max(0, startLine - 1 - CONTEXT_LINES), startLine - 1),
    contextAfter: lines.slice(endLine, endLine + CONTEXT_LINES),
  }
}

const matches = (lines: readonly string[], at: number, wanted: readonly string[]) =>
  wanted.every((line, i) => lines[at + i] === line)

/** How many remembered neighbours are still next to the lines at `at`, nearest first. */
function neighbours(lines: readonly string[], at: number, anchor: Anchor): number {
  let count = 0
  const { contextBefore: before, contextAfter: after, code } = anchor
  for (let i = 1; i <= before.length; i++) {
    if (lines[at - i] !== before[before.length - i]) break
    count++
  }
  for (let i = 0; i < after.length; i++) {
    if (lines[at + code.length + i] !== after[i]) break
    count++
  }
  return count
}

/** Lines such as `}` or blank ones turn up everywhere: alone they identify nothing. */
const distinctive = (code: readonly string[]) => code.join('').replace(/\s/g, '').length >= 8

/**
 * Where a comment's lines are in the file now: the same lines, picked by their neighbours and
 * then by how close they are to where they were. Undefined when they're gone or changed.
 */
export function placeAnchor(
  lines: readonly string[] | undefined,
  anchor: Anchor,
): LineRange | undefined {
  if (!lines) return undefined
  const size = anchor.code.length
  const original = anchor.startLine - 1
  let best: { at: number; score: number } | undefined
  for (let at = 0; at + size <= lines.length; at++) {
    if (!matches(lines, at, anchor.code)) continue
    const score = neighbours(lines, at, anchor)
    if (
      !best ||
      score > best.score ||
      (score === best.score && Math.abs(at - original) < Math.abs(best.at - original))
    ) {
      best = { at, score }
    }
  }
  if (!best) return undefined
  if (best.score === 0 && best.at !== original && !distinctive(anchor.code)) return undefined
  return { startLine: best.at + 1, endLine: best.at + size }
}
