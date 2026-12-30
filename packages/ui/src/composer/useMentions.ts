import {
  extensionMentionTarget,
  type FoundFile,
  mentionLabel,
  mentionText,
  repositoryMentionTarget,
  TEMPLATE_MENTION,
} from '@batonstand/protocol'
import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  hashQuery,
  type MentionItem,
  type MentionRepository,
  type MentionTemplate,
  mentionItems,
  mentionQuery,
  type SearchMentions,
} from './text.ts'

export type SearchFiles = (query: string) => Promise<FoundFile[]>

/** How long typing after `#` pauses before it's searched for. */
const TYPING_PAUSE_MS = 200

interface Typing {
  sigil: '@' | '#'
  query: string
  /** Where the `@` or `#` is, and the cursor. */
  from: number
  to: number
}

/**
 * The `@` and `#` menus: watches what's typed before the cursor, searches for it (`@`: files
 * and artifact templates; `#`: what extensions can find), and handles the keys while the menu
 * is up (↑ ↓ to choose, ↵ or ⇥ to take, Esc to dismiss).
 */
export function useMentions(
  search: SearchFiles | undefined,
  templates: readonly MentionTemplate[] = [],
  searchExtensions?: SearchMentions,
  repositories: readonly MentionRepository[] = [],
) {
  const [typing, setTyping] = useState<Typing>()
  /** What was found, and for which sigil. */
  const [found, setFound] = useState<{ sigil: Typing['sigil']; items: MentionItem[] }>()
  const [selected, setSelected] = useState(0)
  /** The `@` or `#` the user dismissed the menu for. */
  const dismissed = useRef<number>(undefined)
  const editorRef = useRef<Editor>(undefined)
  const latest = useRef({ search, searchExtensions, templates, repositories })
  latest.current = { search, searchExtensions, templates, repositories }

  /** Call whenever the text or the cursor changes. */
  const watch = useCallback((editor: Editor) => {
    editorRef.current = editor
    const { empty, $from } = editor.state.selection
    // A chip counts as one character that no query includes.
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '⟧')
    const { search, searchExtensions, templates, repositories } = latest.current
    let next: Omit<Typing, 'from' | 'to'> | undefined
    if (empty && editor.isFocused) {
      const at =
        search || templates.length > 0 || repositories.length > 0 ? mentionQuery(before) : undefined
      const hash = searchExtensions ? hashQuery(before) : undefined
      if (at !== undefined) next = { sigil: '@', query: at }
      else if (hash !== undefined) next = { sigil: '#', query: hash }
    }
    const from = next && $from.pos - next.query.length - 1
    if (!next || from === undefined) {
      dismissed.current = undefined
      setTyping(undefined)
    } else if (from !== dismissed.current) {
      setTyping({ ...next, from, to: $from.pos })
    }
  }, [])

  const sigil = typing?.sigil
  const query = typing?.query
  useEffect(() => {
    if (sigil === undefined || query === undefined) {
      setFound(undefined)
      return
    }
    let current = true
    const take = (items: MentionItem[]) => {
      if (!current) return
      setFound({ sigil, items })
      setSelected(0)
    }
    const run = () => {
      const searching: Promise<MentionItem[]> =
        sigil === '#'
          ? (latest.current.searchExtensions?.(query) ?? Promise.resolve([])).then((results) =>
              results.map((one): MentionItem => ({ kind: 'extension', found: one })),
            )
          : (latest.current.search?.(query) ?? Promise.resolve([])).then((files) =>
              mentionItems(query, files, latest.current.templates, latest.current.repositories),
            )
      searching.then(take, () => take([]))
    }
    // Extensions may ask a service, so not for every keystroke.
    const wait = setTimeout(run, sigil === '#' ? TYPING_PAUSE_MS : 0)
    return () => {
      current = false
      clearTimeout(wait)
    }
  }, [sigil, query])

  // The last results stay up while the next are looked for.
  const items = typing !== undefined && found?.sigil === typing.sigil ? found.items : undefined
  const open = items !== undefined

  const pick = (item: MentionItem) => {
    const editor = editorRef.current
    if (!editor || !typing) return
    const attrs =
      item.kind === 'repository'
        ? {
            path: repositoryMentionTarget(item.repository.id),
            label: mentionText(item.repository.name),
          }
        : item.kind === 'file'
          ? { path: item.file.path, label: mentionLabel(item.file.path) }
          : item.kind === 'template'
            ? {
                path: `${TEMPLATE_MENTION}${item.template.id}`,
                label: mentionText(item.template.name),
              }
            : {
                path: extensionMentionTarget({ ...item.found, item: item.found.id }),
                label: mentionText(item.found.label),
              }
    editor
      .chain()
      .focus()
      .insertContentAt({ from: typing.from, to: typing.to }, [
        { type: 'mention', attrs },
        { type: 'text', text: ' ' },
      ])
      .run()
    setTyping(undefined)
  }

  /** True when the menu used the key. */
  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!items || !typing) return false
    if (event.key === 'Escape') {
      dismissed.current = typing.from
      setTyping(undefined)
      return true
    }
    if (items.length === 0) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSelected((i) => (i + step + items.length) % items.length)
      return true
    }
    if ((event.key === 'Enter' && !event.shiftKey && !event.metaKey) || event.key === 'Tab') {
      const item = items[selected]
      if (!item || event.shiftKey) return false
      pick(item)
      return true
    }
    return false
  }

  return {
    watch,
    onKeyDown,
    close: () => setTyping(undefined),
    menu:
      open && typing
        ? { sigil: typing.sigil, items, selected, onPick: pick, onHover: setSelected }
        : undefined,
  }
}
