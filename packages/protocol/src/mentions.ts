/**
 * File mentions as a message stores them: `@⟦label⟧(path)`. Spaces,
 * brackets and `%` in the path are percent-encoded, so any file name fits.
 */

/** `@⟦label⟧(target)` and `#⟦title⟧(pull-request:N)`: sigil, label, target. */
export const MENTION = /([@#])⟦([^⟧]*)⟧\(([^)\s]+)\)/g

const encodeTarget = (path: string) =>
  path.replace(/[%()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)

export function decodeTarget(target: string): string {
  return target.replace(/%(25|28|29|20|09|0a|0d)/gi, (_, code) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  )
}

/** The name a mention of a path shows: its last part, with a folder's final slash. */
export function mentionLabel(path: string): string {
  const folder = path.endsWith('/')
  const name = (folder ? path.slice(0, -1) : path).split('/').pop() ?? path
  return `${name}${folder ? '/' : ''}`.replaceAll('⟧', ']')
}

export const formatMention = (path: string, label = mentionLabel(path)) =>
  `@⟦${label}⟧(${encodeTarget(path)})`

/** A message as people read it: each mention as `@name` (or the title it carries). */
export const displayMessage = (message: string) =>
  message.replace(MENTION, (_, sigil: string, label: string) => `${sigil}${label}`)

/** What an extension's mention points at: `ext:<extension id>:<provider>:<item>`. */
export const EXTENSION_MENTION = 'ext:'

export interface ExtensionMention {
  /** The extension's id. */
  extension: string
  provider: string
  item: string
}

/** `ext:…`, with the item's own id percent-encoded, brackets included. */
export function extensionMentionTarget({ extension, provider, item }: ExtensionMention): string {
  const encoded = encodeURIComponent(item).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
  return `${EXTENSION_MENTION}${extension}:${provider}:${encoded}`
}

/** A label as a mention holds it: one line, with no bracket that would end it. */
export const mentionText = (label: string) => label.replace(/\s+/g, ' ').replaceAll('⟧', ']')

/** `#⟦label⟧(ext:…)`. */
export const formatExtensionMention = (mention: ExtensionMention, label: string): string =>
  `#⟦${mentionText(label)}⟧(${extensionMentionTarget(mention)})`

export function parseExtensionMention(target: string): ExtensionMention | undefined {
  const parts = /^ext:([0-9a-f]{32}):([a-zA-Z0-9][a-zA-Z0-9._-]{0,79}):([^:\s()]+)$/.exec(target)
  if (!parts) return undefined
  const [, extension = '', provider = '', item = ''] = parts
  try {
    return { extension, provider, item: decodeURIComponent(item) }
  } catch {
    return undefined
  }
}

/** What a mention of a repository points at: `repo:<repository id>`. */
export const REPOSITORY_MENTION = 'repo:'

export const repositoryMentionTarget = (repositoryId: string) =>
  `${REPOSITORY_MENTION}${repositoryId}`

/** The repository a mention's target points at, if it is one. */
export function parseRepositoryMention(target: string): string | undefined {
  return /^repo:([\w-]+)$/.exec(target)?.[1]
}

/** The repositories a message mentions, each once, in the order first mentioned. */
export function mentionedRepositories(message: string): string[] {
  const found: string[] = []
  for (const [, sigil, , target = ''] of message.matchAll(MENTION)) {
    const id = sigil === '@' ? parseRepositoryMention(target) : undefined
    if (id && !found.includes(id)) found.push(id)
  }
  return found
}
