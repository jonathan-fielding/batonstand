import {
  type CommandOutput,
  type ProtocolError,
  type SearchMatch,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useCenterTabs } from './diffs.ts'
import { Highlight } from './Highlight.tsx'
import {
  SEARCH_INPUT,
  SEARCH_ITEM,
  SEARCH_LIST,
  SEARCH_NOTE,
  SearchDialog,
  useListSelection,
} from './SearchDialog.tsx'
import { useOverlay } from './search-overlay.ts'

/** Typing pauses this long before the files are searched. */
const PAUSE_MS = 200

interface Options {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

/** What was last searched for, kept while the app runs, so ⇧⌘F returns to it. */
const useLastSearch = create<{ query: string; options: Options }>()(() => ({
  query: '',
  options: { caseSensitive: false, wholeWord: false, regex: false },
}))

const TOGGLES: { option: keyof Options; label: string; text: string }[] = [
  { option: 'caseSensitive', label: 'Match case', text: 'Aa' },
  { option: 'wholeWord', label: 'Match whole words', text: 'ab' },
  { option: 'regex', label: 'Use a regular expression', text: '.*' },
]

/** Matches by file, in the order they came. */
function byFile(matches: readonly SearchMatch[]) {
  const files = new Map<string, SearchMatch[]>()
  for (const match of matches) {
    const list = files.get(match.path)
    if (list) list.push(match)
    else files.set(match.path, [match])
  }
  return [...files]
}

/** ⇧⌘F: the workspace's lines that hold some text, with ripgrep. */
export function SearchFiles({ workspace }: { workspace: Workspace }) {
  const close = useOverlay((s) => s.close)
  const { query, options } = useLastSearch()
  const [searched, setSearched] = useState(query)
  useEffect(() => {
    const timer = setTimeout(() => setSearched(query), PAUSE_MS)
    return () => clearTimeout(timer)
  }, [query])
  const results = useQuery<CommandOutput<'files.grep'>, ProtocolError>({
    queryKey: ['grep', workspace.id, searched, options],
    queryFn: async () =>
      unwrap(
        await window.api.invoke('files.grep', {
          workspaceId: workspace.id,
          query: searched,
          ...options,
        }),
      ),
    enabled: searched !== '',
    placeholderData: keepPreviousData,
    // A newer search cuts an older one short, so nothing is worth keeping.
    gcTime: 0,
    retry: false,
  })
  const matches = searched ? (results.data?.matches ?? []) : []
  const files = byFile(matches)
  const rowId = (match: SearchMatch) => `${match.line}:${match.path}`
  const selection = useListSelection(matches.map(rowId))
  const open = (match: SearchMatch) => {
    useCenterTabs.getState().openView(workspace.id, match.path, match.line)
    close()
  }

  return (
    <SearchDialog label="Search in files" testId="search-files-dialog" onClose={close}>
      <Command label="Search in files" shouldFilter={false} loop {...selection}>
        <div className="relative">
          <Command.Input
            value={query}
            onValueChange={(value) => useLastSearch.setState({ query: value.slice(0, 500) })}
            placeholder="Search in files..."
            className={`${SEARCH_INPUT} pr-28`}
          />
          <div className="absolute top-1/2 right-3 flex -translate-y-1/2 gap-1">
            {TOGGLES.map(({ option, label, text }) => (
              <button
                key={option}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={options[option]}
                // ↵ stays with the results.
                onKeyDown={(event) => event.key === 'Enter' && event.stopPropagation()}
                onClick={() =>
                  useLastSearch.setState({ options: { ...options, [option]: !options[option] } })
                }
                className="rounded border border-border px-1.5 py-0.5 font-mono text-xs text-fg-muted aria-pressed:border-accent aria-pressed:text-fg"
              >
                {text}
              </button>
            ))}
          </div>
        </div>
        <p className="border-b border-border px-4 py-1 text-xs text-fg-muted" role="status">
          {!searched
            ? 'Ignored files aren’t searched.'
            : results.isFetching
              ? 'Searching…'
              : results.error
                ? ''
                : `${matches.length}${results.data?.truncated ? '+' : ''} ${matches.length === 1 ? 'line' : 'lines'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}${results.data?.truncated ? '. Narrow the search to see the rest.' : ''}`}
        </p>
        <Command.List className={SEARCH_LIST}>
          {results.error && searched ? (
            <p role="alert" className={`${SEARCH_NOTE} font-mono text-danger whitespace-pre-wrap`}>
              {results.error.message}
            </p>
          ) : (
            files.map(([path, lines]) => (
              <Command.Group
                key={path}
                heading={path}
                className="[&_[cmdk-group-heading]]:truncate [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium"
              >
                {lines.map((match) => (
                  <Command.Item
                    key={match.line}
                    value={rowId(match)}
                    onSelect={() => open(match)}
                    className={`${SEARCH_ITEM} font-mono text-xs`}
                  >
                    <span className="w-10 shrink-0 text-right text-fg-muted">{match.line}</span>
                    <span className="truncate whitespace-pre">
                      <Highlight text={match.text} ranges={match.ranges} />
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            ))
          )}
        </Command.List>
      </Command>
    </SearchDialog>
  )
}
