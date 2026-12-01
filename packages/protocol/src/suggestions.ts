/** A review comment's text, split into prose and ```suggestion blocks. */
export type BodyPart = { kind: 'text'; text: string } | { kind: 'suggestion'; lines: string[] }

/** A suggestion: a fence of three or more backticks tagged `suggestion`, closed by the same. */
const SUGGESTION = /^(`{3,})suggestion[^\n]*\n(?:([\s\S]*?)\n)??\1`*[ \t]*$/gm

export function bodyParts(body: string): BodyPart[] {
  const text = body.replaceAll('\r\n', '\n')
  const parts: BodyPart[] = []
  let from = 0
  const prose = (to: number) => {
    const between = text.slice(from, to).trim()
    if (between) parts.push({ kind: 'text', text: between })
  }
  for (const match of text.matchAll(SUGGESTION)) {
    prose(match.index)
    // An empty block suggests deleting the lines.
    parts.push({ kind: 'suggestion', lines: match[2] === undefined ? [] : match[2].split('\n') })
    from = match.index + match[0].length
  }
  prose(text.length)
  return parts
}
