import { bodyParts } from '@batonstand/protocol'

export { type BodyPart, bodyParts } from '@batonstand/protocol'

/** A comment in one line, for a list: its first prose, else what it is. */
export function summaryOf(body: string): string {
  const prose = bodyParts(body).find((part) => part.kind === 'text')
  return prose ? prose.text : 'Suggested change'
}

/** A suggestion block holding `lines`, to be edited into the proposed text. */
export function suggestionBlock(lines: readonly string[]): string {
  const longest = Math.max(
    2,
    ...lines.flatMap((line) => [...line.matchAll(/`+/g)].map((run) => run[0].length)),
  )
  const fence = '`'.repeat(longest + 1)
  return [`${fence}suggestion`, ...lines.map((line) => line.replace(/\r$/, '')), fence].join('\n')
}
