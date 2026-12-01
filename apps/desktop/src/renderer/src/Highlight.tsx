/** Where in a text a query matched: from, and up to. */
export type Range = readonly [number, number]

/** Character positions as ranges. */
export function rangesOf(indices: readonly number[]): Range[] {
  const ranges: [number, number][] = []
  for (const index of indices) {
    const last = ranges.at(-1)
    if (last && last[1] === index) last[1] = index + 1
    else ranges.push([index, index + 1])
  }
  return ranges
}

/**
 * Search highlighting: what matched stays at full strength and the rest dims.
 * With a query but nothing of this text matched, all of it dims; without one it's plain.
 */
export function Highlight({
  text,
  ranges,
}: {
  text: string
  /** Left out without a query. */
  ranges?: readonly Range[]
}) {
  if (!ranges) return text
  const parts: { from: number; text: string; match: boolean }[] = []
  let at = 0
  const add = (to: number, match: boolean) => {
    if (to > at) parts.push({ from: at, text: text.slice(at, to), match })
    at = Math.max(at, to)
  }
  for (const [from, to] of ranges) {
    add(from, false)
    add(to, true)
  }
  add(text.length, false)
  return parts.map((part) =>
    part.match ? (
      <mark key={part.from} className="bg-transparent text-inherit">
        {part.text}
      </mark>
    ) : (
      <span key={part.from} className="opacity-50">
        {part.text}
      </span>
    ),
  )
}
