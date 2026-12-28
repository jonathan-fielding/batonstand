/**
 * The block each pull request of a change carries in its description: what the change is, and
 * where the other pull requests are. It sits between two comments that name the change, so it
 * is found by the change's id (not by the branch name) and replaced without touching the rest
 * of the text.
 */

export interface LinkedPull {
  repo: string
  number: number
  url: string
  state: 'open' | 'closed' | 'merged'
}

const start = (changeId: string) => `<!-- batonstand-change:${changeId} -->`
const END = '<!-- /batonstand-change -->'

/** The block for `own`, among all the change's pull requests (itself included). */
export function renderBlock(
  changeId: string,
  title: string,
  pulls: readonly LinkedPull[],
  own: LinkedPull,
  /** The repository names in the order they are meant to be released. */
  order: readonly string[],
): string {
  const lines = [
    start(changeId),
    `**Part of the change “${title}”** — related pull requests:`,
    '',
    ...pulls.map(
      (p) =>
        `- ${p.repo} [#${p.number}](${p.url}) (${p.state})${p.url === own.url ? ' ← this one' : ''}`,
    ),
  ]
  if (order.length > 1) lines.push('', `Suggested merge order: ${order.join(' → ')}.`)
  lines.push(END)
  return lines.join('\n')
}

/** `body` with the change's block put in: replacing its earlier one, or added at the end. */
export function applyBlock(body: string, changeId: string, block: string): string {
  const from = body.indexOf(start(changeId))
  const to = from === -1 ? -1 : body.indexOf(END, from)
  if (from !== -1 && to !== -1) return body.slice(0, from) + block + body.slice(to + END.length)
  const text = body.trimEnd()
  return text ? `${text}\n\n${block}\n` : `${block}\n`
}

/** `body` without the change's block, as when only one pull request is left. */
export function removeBlock(body: string, changeId: string): string {
  const from = body.indexOf(start(changeId))
  const to = from === -1 ? -1 : body.indexOf(END, from)
  if (from === -1 || to === -1) return body
  return (body.slice(0, from).trimEnd() + body.slice(to + END.length)).replace(/\n{3,}/g, '\n\n')
}
