import type { SlashCommand } from '@batonstand/protocol'
import type { Editor } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { commandQuery, type ListCommands, matchingCommands, namesCommand } from './commands.ts'

/**
 * The `/` menu: up while a command's name is being typed at the start of the message. ↑ ↓
 * choose, ↵ or ⇥ take, Esc dismisses. ↵ on a name typed in full sends it.
 */
export function useCommandMenu(list: ListCommands | undefined) {
  /** What's typed after the `/`, and where the cursor is. */
  const [typing, setTyping] = useState<{ query: string; to: number }>()
  const [commands, setCommands] = useState<SlashCommand[]>()
  const [failure, setFailure] = useState<string>()
  const [selected, setSelected] = useState(0)
  const dismissed = useRef(false)
  const editorRef = useRef<Editor>(undefined)
  const latest = useRef(list)
  latest.current = list

  /** Call whenever the text or the cursor changes. */
  const watch = useCallback((editor: Editor) => {
    editorRef.current = editor
    const { empty, $from } = editor.state.selection
    const query =
      latest.current && empty && editor.isFocused && $from.index(0) === 0
        ? commandQuery($from.parent.textBetween(0, $from.parentOffset, undefined, '⟧'))
        : undefined
    if (query === undefined) {
      dismissed.current = false
      setTyping(undefined)
    } else if (!dismissed.current) {
      setTyping({ query, to: $from.pos })
    }
  }, [])

  // Asked for each time the menu opens, as commands come and go with the files that hold them.
  const open = typing !== undefined
  useEffect(() => {
    if (!open) return
    let current = true
    setFailure(undefined)
    latest.current?.().then(
      (found) => current && setCommands(found),
      (error: Error) => current && setFailure(error.message),
    )
    return () => {
      current = false
    }
  }, [open])

  const query = typing?.query
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search starts at the top
  useEffect(() => setSelected(0), [query])

  const items = typing && commands ? matchingCommands(typing.query, commands) : []
  const index = Math.min(selected, Math.max(items.length - 1, 0))

  const pick = (command: SlashCommand) => {
    const editor = editorRef.current
    if (!editor || !typing) return
    // The `/` is the first thing in the first line, at position 1.
    editor
      .chain()
      .focus()
      .insertContentAt({ from: 1, to: typing.to }, [{ type: 'text', text: `/${command.name} ` }])
      .run()
    setTyping(undefined)
  }

  /** True when the menu used the key. */
  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!typing) return false
    if (event.key === 'Escape') {
      dismissed.current = true
      setTyping(undefined)
      return true
    }
    if (items.length === 0) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSelected((index + step + items.length) % items.length)
      return true
    }
    const enter = event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey
    if ((enter || event.key === 'Tab') && !event.shiftKey) {
      const command = items[index]
      if (!command || (enter && namesCommand(typing.query, command))) return false
      pick(command)
      return true
    }
    return false
  }

  const status = failure ?? (commands ? 'No matching commands' : 'Asking Claude Code…')
  return {
    watch,
    onKeyDown,
    close: () => setTyping(undefined),
    menu: typing
      ? { items, status, selected: index, onPick: pick, onHover: setSelected }
      : undefined,
  }
}
