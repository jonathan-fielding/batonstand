import { type FoundFile, type ProtocolError, unwrap, type Workspace } from '@batonstand/protocol'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import { useEffect, useRef, useState } from 'react'
import { useCenterTabs } from './diffs.ts'
import { Highlight, rangesOf } from './Highlight.tsx'
import {
  SEARCH_INPUT,
  SEARCH_ITEM,
  SEARCH_LIST,
  SEARCH_NOTE,
  SearchDialog,
  useListSelection,
} from './SearchDialog.tsx'
import { useOverlay } from './search-overlay.ts'

/** A file's name, then its folder, each with what matched. */
function FileName({ file, typed }: { file: FoundFile; typed: boolean }) {
  const at = file.path.lastIndexOf('/') + 1
  const name = file.indices.filter((i) => i >= at).map((i) => i - at)
  const folder = file.indices.filter((i) => i < at - 1)
  return (
    <>
      <span className="shrink-0 text-xs" data-part="name">
        <Highlight text={file.path.slice(at)} ranges={typed ? rangesOf(name) : undefined} />
      </span>
      {at > 0 && (
        <span className="truncate text-[10px] text-fg-muted" data-part="folder">
          <Highlight
            text={file.path.slice(0, at - 1)}
            ranges={typed ? rangesOf(folder) : undefined}
          />
        </span>
      )}
    </>
  )
}

/** ⌘P: opens one of the workspace's files by typing some of its path. */
export function QuickOpen({ workspace }: { workspace: Workspace }) {
  const close = useOverlay((s) => s.close)
  const [query, setQuery] = useState('')
  const found = useQuery<{ query: string; files: FoundFile[] }, ProtocolError>({
    queryKey: ['quick-open', workspace.id, query],
    queryFn: async () => ({
      query,
      ...unwrap(
        await window.api.invoke('files.search', {
          workspaceId: workspace.id,
          query: query.trim(),
          filesOnly: true,
        }),
      ),
    }),
    // The last results stay up while the next are ranked.
    placeholderData: keepPreviousData,
    gcTime: 0,
    retry: false,
  })
  const files = found.data?.files ?? []
  const selection = useListSelection(files.map((file) => file.path))
  /** The results are for what's typed now. */
  const current = found.data?.query === query
  const open = (path: string) => {
    useCenterTabs.getState().openView(workspace.id, path)
    close()
  }
  // ↵ pressed before the results caught up opens the first of those that come.
  const waiting = useRef(false)
  useEffect(() => {
    if (!current || !waiting.current) return
    waiting.current = false
    const first = found.data?.files[0]
    if (first) {
      useCenterTabs.getState().openView(workspace.id, first.path)
      close()
    }
  }, [current, found.data, workspace.id, close])

  return (
    <SearchDialog label="Quick open" testId="quick-open-dialog" onClose={close}>
      <Command label="Quick open" shouldFilter={false} loop {...selection}>
        <Command.Input
          value={query}
          onValueChange={(value) => {
            waiting.current = false
            setQuery(value)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || current) return
            event.preventDefault()
            waiting.current = true
          }}
          placeholder="Search files by name..."
          className={SEARCH_INPUT}
        />
        <Command.List className={SEARCH_LIST} data-current={current}>
          {found.error ? (
            <p role="alert" className={`${SEARCH_NOTE} text-danger`}>
              {found.error.message}
            </p>
          ) : !found.data ? (
            <p className={SEARCH_NOTE}>Listing files…</p>
          ) : files.length === 0 ? (
            <p className={SEARCH_NOTE}>No matching files</p>
          ) : (
            files.map((file) => (
              <Command.Item
                key={file.path}
                value={file.path}
                onSelect={() => open(file.path)}
                className={SEARCH_ITEM}
              >
                <FileName file={file} typed={found.data.query.trim() !== ''} />
              </Command.Item>
            ))
          )}
        </Command.List>
      </Command>
    </SearchDialog>
  )
}
