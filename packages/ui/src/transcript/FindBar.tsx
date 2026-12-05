import type { StoredSessionEvent } from '@batonstand/protocol'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useExpanded } from './expanded.ts'
import { type FindMatch, findMatches, findTargets } from './find.ts'
import { clearMarks, markMatches } from './find-dom.ts'
import { layoutTranscript } from './grouping.ts'
import { buildTranscript } from './model.ts'

const BUTTON = 'rounded p-1 text-fg-muted hover:bg-fg/5 hover:text-fg disabled:opacity-40'

/**
 * Find in chat: starts at the newest match and steps back through older ones (↵ or ⌘G), or
 * forward again (⇧↵). Escape closes it, leaving open whatever the match was in.
 */
export function FindBar({
  events,
  container,
  focus,
  onJump,
  onClose,
}: {
  events: readonly StoredSessionEvent[]
  /** The element the transcript scrolls in. */
  container: () => Element | null
  /** Changes each time find is asked for again. */
  focus: number
  /** Before scrolling to a match, so that nothing scrolls it away again. */
  onJump: () => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  /** The match chosen; until one is, the newest. */
  const [chosen, setChosen] = useState<{ id: string; nth: number }>()
  const input = useRef<HTMLInputElement>(null)
  const targets = useMemo(() => findTargets(layoutTranscript(buildTranscript(events))), [events])
  const matches = useMemo(() => findMatches(targets, query), [targets, query])
  const found = matches.findIndex((m) => m.target.id === chosen?.id && m.nth === chosen.nth)
  const at = found >= 0 ? found : matches.length - 1
  const current: FindMatch | undefined = matches[at]

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked for again, even if open
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focus])

  const step = (by: 1 | -1) => {
    const next = matches[(at + by + matches.length) % matches.length]
    if (next) setChosen({ id: next.target.id, nth: next.nth })
  }

  // The latest of what changes as the chat grows, for marking without jumping again.
  const latest = useRef({ matches, current, query, container, onJump })
  latest.current = { matches, current, query, container, onJump }
  const mark = useRef((scroll: boolean) => {
    const { matches, current, query, container } = latest.current
    const element = container()
    if (!element) return
    markMatches(
      element,
      {
        targets: [...new Set(matches.map((m) => m.target.id))],
        query,
        ...(current && { current: { id: current.target.id, nth: current.nth } }),
      },
      scroll,
    )
  })

  const currentId = current?.target.id
  const currentNth = current?.nth
  // A new match to show: open what hides it, then go to it once it's drawn.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another match, or another query
  useEffect(() => {
    const target = latest.current.current?.target
    if (!target || currentId === undefined) {
      mark.current(false)
      return
    }
    latest.current.onJump()
    useExpanded.getState().reveal(target.path)
    const frame = requestAnimationFrame(() => mark.current(true))
    return () => cancelAnimationFrame(frame)
  }, [currentId, currentNth, query])

  // Cards opened, code coloured, messages arriving: mark again where things now are.
  useEffect(() => {
    const element = latest.current.container()
    if (!element) return
    let frame = 0
    const observer = new MutationObserver((changes) => {
      if (changes.every((change) => change.type === 'attributes')) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => mark.current(false))
    })
    observer.observe(element, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      clearMarks(element)
    }
  }, [])

  return (
    <search
      aria-label="Find in chat"
      className="flex items-center gap-1 self-end rounded-md border border-border bg-bg-elevated px-2 py-1 shadow-sm"
    >
      <input
        ref={input}
        type="search"
        aria-label="Find in chat"
        placeholder="Find in chat"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setChosen(undefined)
        }}
        onKeyDown={(event) => {
          const again = event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'g'
          if (event.key === 'Enter' || again) {
            event.preventDefault()
            step(event.key === 'Enter' && event.shiftKey ? 1 : -1)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }}
        // The close button beside it does for the field's own.
        className="w-56 bg-transparent text-sm outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      <span role="status" className="min-w-16 text-right text-xs text-fg-muted tabular-nums">
        {query && (matches.length ? `${at + 1} of ${matches.length}` : 'No matches')}
      </span>
      <button
        type="button"
        aria-label="Older match"
        title="Older match (↵)"
        disabled={!matches.length}
        onClick={() => step(-1)}
        className={BUTTON}
      >
        <ChevronUp className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Newer match"
        title="Newer match (⇧↵)"
        disabled={!matches.length}
        onClick={() => step(1)}
        className={BUTTON}
      >
        <ChevronDown className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Close find"
        title="Close (Esc)"
        onClick={onClose}
        className={BUTTON}
      >
        <X className="size-4" aria-hidden />
      </button>
    </search>
  )
}
