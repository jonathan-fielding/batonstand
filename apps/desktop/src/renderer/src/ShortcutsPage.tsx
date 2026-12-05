import {
  COMMAND_SHORTCUTS,
  FIXED_SHORTCUTS,
  formatShortcut,
  KEYBOARD_SHORTCUTS_SETTING,
  MENU_COMMANDS,
  type MenuCommand,
  SHORTCUT_CATEGORIES,
  type ShortcutCategory,
  type ShortcutOverrides,
  shortcutFor,
  shortcutFromKeys,
  shortcutProblem,
} from '@batonstand/protocol'
import fuzzysort from 'fuzzysort'
import { type KeyboardEvent, useState } from 'react'
import { useSetSetting } from './settings.ts'
import { useShortcutOverrides } from './shortcuts.ts'

interface Entry {
  /** Left out for a fixed shortcut. */
  id?: MenuCommand
  category: ShortcutCategory
  title: string
  keys: string
  /** The keys as written, so they can be searched for too. */
  written: string
}

const entries = (overrides: ShortcutOverrides): Entry[] => {
  const entry = (of: Omit<Entry, 'written'>) => ({ ...of, written: formatShortcut(of.keys) })
  return [
    ...MENU_COMMANDS.map((id) =>
      entry({ ...COMMAND_SHORTCUTS[id], id, keys: shortcutFor(id, overrides) }),
    ),
    ...FIXED_SHORTCUTS.map(entry),
  ]
}

/** Those matching what's typed, by name, category or keys; all of them for nothing. */
const search = (all: Entry[], query: string): readonly Entry[] =>
  query.trim()
    ? fuzzysort
        .go(query.trim(), all, {
          keys: ['title', 'category', 'written', 'keys', 'id'],
          limit: 0,
          threshold: 0.5,
        })
        .map((result) => result.obj)
    : all

const BUTTON = 'rounded-md border border-border px-2 py-1 text-xs hover:bg-fg/5'
const KEYS = 'min-w-20 rounded-md border border-border px-2 py-1 text-center font-sans text-sm'

/** A command's shortcut: click it, then press the keys it should have. */
function Recorder({
  id,
  keys,
  overrides,
}: {
  id: MenuCommand
  keys: string
  overrides: ShortcutOverrides
}) {
  const save = useSetSetting(KEYBOARD_SHORTCUTS_SETTING)
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string>()
  const { title, keys: standard } = COMMAND_SHORTCUTS[id]
  const stop = () => {
    setRecording(false)
    setProblem(undefined)
  }
  /** Gives the command these keys, unless something stands in the way. */
  const use = (next: string) => {
    const wrong = shortcutProblem(id, next, overrides)
    if (wrong) {
      setProblem(wrong)
      return
    }
    const { [id]: _, ...rest } = overrides
    save.mutate(next === standard ? rest : { ...rest, [id]: next })
    stop()
  }
  const press = (event: KeyboardEvent) => {
    if (!recording) return
    // Tab moves on, as ever; with ⌃ it's a shortcut.
    if (event.key === 'Tab' && !(event.ctrlKey || event.metaKey)) return
    // Kept from the menu and the window, which would act on it.
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') return stop()
    const next = shortcutFromKeys(event)
    if (next) use(next)
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {overrides[id] !== undefined && (
          <button
            type="button"
            className={BUTTON}
            aria-label={`Reset ${title}`}
            onClick={() => use(standard)}
          >
            Reset
          </button>
        )}
        <button
          type="button"
          aria-label={`Change shortcut: ${title}, ${recording ? 'Type shortcut' : formatShortcut(keys)}`}
          onClick={() => setRecording(true)}
          // The space bar and ↵ would click it again.
          onKeyUp={(event) => recording && event.preventDefault()}
          onKeyDown={press}
          onBlur={stop}
          className={`${KEYS} hover:bg-fg/5 ${recording ? 'border-accent text-fg-muted' : ''}`}
        >
          {recording ? 'Type shortcut' : formatShortcut(keys)}
        </button>
      </div>
      {problem && (
        <span role="alert" className="text-xs text-danger">
          {problem}
        </span>
      )}
    </div>
  )
}

/** Personal → Keyboard shortcuts: every one there is, and changing the menu's. */
export function ShortcutsPage() {
  const overrides = useShortcutOverrides()
  const [query, setQuery] = useState('')
  const found = search(entries(overrides), query)
  return (
    <>
      <input
        type="search"
        aria-label="Search shortcuts"
        placeholder="Search shortcuts..."
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        spellCheck={false}
        className="w-full max-w-sm rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text"
      />
      {found.length === 0 && <p className="mt-4 text-sm text-fg-muted">No shortcuts match.</p>}
      {SHORTCUT_CATEGORIES.map((category) => {
        const rows = found.filter((entry) => entry.category === category)
        if (rows.length === 0) return null
        return (
          <section key={category} aria-label={category} className="mt-6">
            <h2 className="pb-1 text-xs font-medium text-fg-muted">{category}</h2>
            <ul>
              {rows.map((entry) => (
                <li
                  key={entry.id ?? `${entry.title} ${entry.keys}`}
                  data-shortcut={entry.id ?? 'fixed'}
                  className="flex items-center gap-6 border-b border-border py-2 last:border-b-0"
                >
                  <span className="min-w-0 flex-1 text-sm">{entry.title}</span>
                  {entry.id ? (
                    <Recorder id={entry.id} keys={entry.keys} overrides={overrides} />
                  ) : (
                    <>
                      <span className="text-xs text-fg-muted">Fixed shortcut</span>
                      <kbd className={`${KEYS} text-fg-muted`}>{entry.written}</kbd>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </>
  )
}
