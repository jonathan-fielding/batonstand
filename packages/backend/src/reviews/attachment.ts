/**
 * The file that carries review comments to the agent, saved under
 * `.context/attachments/comments/`.
 */

export interface AttachedThread {
  path: string
  side: 'old' | 'new'
  /** Where the lines are now, or were when the comment was written if outdated. */
  startLine: number
  endLine: number
  outdated: boolean
  code: readonly string[]
  comments: readonly { body: string; author: 'user' | 'agent' }[]
}

/** A fence longer than any run of backticks inside it. */
function fenced(lines: readonly string[]): string {
  const longest = Math.max(
    2,
    ...lines.flatMap((line) => [...line.matchAll(/`+/g)].map((run) => run[0].length)),
  )
  const fence = '`'.repeat(longest + 1)
  return [fence, ...lines.map((line) => line.replace(/\r$/, '')), fence].join('\n')
}

function heading({ path, side, startLine, endLine, outdated }: AttachedThread): string {
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`
  const notes = [
    side === 'old' && 'removed code, numbered as before the change',
    outdated && 'outdated: this code has changed since',
  ].filter(Boolean)
  return `## ${path}, ${lines}${notes.length ? ` (${notes.join('; ')})` : ''}`
}

/** A comment's text, marked when the agent wrote it (DiffComment). */
const byline = ({ body, author }: AttachedThread['comments'][number]) =>
  author === 'agent' ? `(Written by the agent.)\n\n${body}` : body

export function reviewDocument(threads: readonly AttachedThread[]): string {
  const parts = [
    '# Review comments',
    'The user left these comments on this workspace’s changes. Each shows the lines it is about, then the comment, then any replies. A block marked `suggestion` is the text the user proposes in place of those lines. Comments marked as written by the agent are its own, from earlier.',
  ]
  for (const thread of threads) {
    const [first, ...replies] = thread.comments
    parts.push(heading(thread), fenced(thread.code), first ? byline(first) : '')
    for (const reply of replies) parts.push(`Reply:\n\n${byline(reply)}`)
  }
  return `${parts.join('\n\n')}\n`
}
