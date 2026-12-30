import {
  decodeTarget,
  type FoundFile,
  type FoundMention,
  MENTION,
  parseExtensionMention,
  TEMPLATE_MENTION,
} from '@batonstand/protocol'
import type { JSONContent } from '@tiptap/core'

/**
 * The composer's draft as text: one paragraph per line, with file mentions as
 * `@⟦label⟧(path)`, and extensions' as `#⟦label⟧(ext:…)`, which the editor shows as chips.
 */

function inline(line: string): JSONContent[] {
  const content: JSONContent[] = []
  let from = 0
  for (const match of line.matchAll(MENTION)) {
    const [whole, sigil, label = '', target = ''] = match
    // Files, templates and extensions' mentions are chips; others (`user:`, pull requests)
    // stay as written.
    const extension = sigil === '#' && parseExtensionMention(target) !== undefined
    const other = /^[a-z-]+:/.test(target) && !target.startsWith(TEMPLATE_MENTION)
    if (!extension && (sigil !== '@' || other)) continue
    if (match.index > from) content.push({ type: 'text', text: line.slice(from, match.index) })
    // An extension's target is kept as it is: it names the item, not a path.
    const path = extension ? target : decodeTarget(target)
    content.push({ type: 'mention', attrs: { path, label } })
    from = match.index + whole.length
  }
  if (from < line.length) content.push({ type: 'text', text: line.slice(from) })
  return content
}

export function textToDoc(text: string): JSONContent {
  return {
    type: 'doc',
    content: text.split('\n').map((line) => {
      const content = inline(line)
      return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' }
    }),
  }
}

/** The message a draft sends: its lines, with leading and trailing blank lines dropped. */
export function messageText(text: string): string {
  return text.replace(/^\s*\n|\n\s*$/g, '').trimEnd()
}

/** A paste longer than this becomes a file. */
export const LONG_PASTE = { characters: 5000, lines: 90 }

export const isLongPaste = (text: string) =>
  text.length > LONG_PASTE.characters ||
  text.replace(/\n$/, '').split('\n').length > LONG_PASTE.lines

/** What's being typed after an `@` that starts a word, ending at the cursor. */
export function mentionQuery(textBefore: string): string | undefined {
  return /(?:^|[\s(])@([^\s@⟦⟧]*)$/.exec(textBefore)?.[1]
}

/** What's being typed after a `#` that starts a word: at least a character of it. */
export function hashQuery(textBefore: string): string | undefined {
  return /(?:^|[\s(])#([^\s#@⟦⟧]+)$/.exec(textBefore)?.[1]
}

export type SearchMentions = (query: string) => Promise<FoundMention[]>

/** An artifact template `@` can mention. */
export interface MentionTemplate {
  id: string
  name: string
  description: string
}

/** A repository `@` can mention, to have the agents read it for context. */
export interface MentionRepository {
  id: string
  name: string
}

export type MentionItem =
  | { kind: 'repository'; repository: MentionRepository }
  | { kind: 'file'; file: FoundFile }
  | { kind: 'template'; template: MentionTemplate }
  | { kind: 'extension'; found: FoundMention }

/**
 * What the `@` menu lists: the repositories and templates whose names hold what's typed, and the
 * files found.
 * One with a word beginning that way comes before the files; the rest come after.
 */
export function mentionItems(
  query: string,
  files: readonly FoundFile[],
  templates: readonly MentionTemplate[],
  repositories: readonly MentionRepository[] = [],
): MentionItem[] {
  const typed = query.toLowerCase()
  // Only once something is typed: an `@` alone is for files.
  const repos = repositories
    .filter((r) => typed !== '' && r.name.toLowerCase().includes(typed))
    .map((repository): MentionItem => ({ kind: 'repository', repository }))
  const matching = templates.filter((t) => t.name.toLowerCase().includes(typed))
  const first = matching.filter(
    (t) =>
      typed !== '' &&
      t.name
        .toLowerCase()
        .split(/[\s-]+/)
        .some((word) => word.startsWith(typed)),
  )
  const item = (template: MentionTemplate): MentionItem => ({ kind: 'template', template })
  return [
    ...repos,
    ...first.map(item),
    ...files.map((file): MentionItem => ({ kind: 'file', file })),
    ...matching.filter((t) => !first.includes(t)).map(item),
  ]
}
