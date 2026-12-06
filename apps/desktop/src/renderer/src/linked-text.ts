/**
 * Web addresses in plain text, such as an extension's message, found so they can be shown as
 * links. Only https: anything else stays text.
 */

export type Piece = { text: string } | { url: string }

/** An https address, up to a space or a quote mark. */
const ADDRESS = /https:\/\/[^\s<>"'“”‘’]+/g
/** What ends a sentence or wraps an address, rather than being part of it. */
const TRAILING = '.,;:!?)]}—–-'

/** The address without what ends the sentence after it; a `)` it opened stays. */
function trimmed(url: string): string {
  let end = url.length
  for (; end > 0; end -= 1) {
    const last = url[end - 1] ?? ''
    if (!TRAILING.includes(last)) break
    if (last === ')') {
      const kept = url.slice(0, end)
      const opened = kept.split('(').length - 1
      const closed = kept.split(')').length - 1
      if (opened >= closed) break
    }
  }
  return url.slice(0, end)
}

/** The text in pieces: plain text, and the addresses in it. */
export function linkPieces(text: string): Piece[] {
  const pieces: Piece[] = []
  let from = 0
  for (const match of text.matchAll(ADDRESS)) {
    const url = trimmed(match[0])
    if (url.length <= 'https://'.length || !URL.canParse(url)) continue
    const at = match.index
    if (at > from) pieces.push({ text: text.slice(from, at) })
    pieces.push({ url })
    from = at + url.length
  }
  if (from < text.length) pieces.push({ text: text.slice(from) })
  return pieces
}
