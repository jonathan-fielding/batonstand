import { type FileEntry, type ProtocolError, unwrap, type Workspace } from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from 'lucide-react'
import { Fragment, type KeyboardEvent, useRef, useState } from 'react'
import { create } from 'zustand'
import { useCenterTabs } from './diffs.ts'

/** The folders open in each workspace's tree; not remembered between runs. */
export const useTreeState = create<{
  open: Record<string, readonly string[]>
  toggle(workspaceId: string, path: string, open: boolean): void
}>()((set) => ({
  open: {},
  toggle: (workspaceId, path, open) =>
    set((state) => {
      const others = (state.open[workspaceId] ?? []).filter((p) => p !== path)
      return { open: { ...state.open, [workspaceId]: open ? [...others, path] : others } }
    }),
}))

const NONE: readonly string[] = []

/** One folder's entries; read again when the workspace's files change (useDiffChanges). */
function useFolder(workspaceId: string, path: string) {
  return useQuery({
    queryKey: ['tree', workspaceId, path],
    queryFn: async () => unwrap(await window.api.invoke('files.list', { workspaceId, path })),
    staleTime: 0,
    retry: false,
  })
}

interface TreeProps {
  workspaceId: string
  open: readonly string[]
  /** The file shown in the file tab. */
  shown: string | undefined
  /** The one row Tab reaches; the first until the keyboard has been on another. */
  current: string | undefined
  onFocus: (path: string) => void
  onChoose: (entry: FileEntry) => void
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** A line saying how a folder's listing stands, where its rows would be. */
function Note({ depth, danger, children }: { depth: number; danger?: boolean; children: string }) {
  return (
    <p
      role={danger ? 'alert' : undefined}
      className={`py-0.5 pr-2 text-xs ${danger ? 'text-danger' : 'text-fg-muted'}`}
      style={{ paddingLeft: `${depth * 0.75 + 1.75}rem` }}
    >
      {children}
    </p>
  )
}

function Rows({ path, depth, ...tree }: TreeProps & { path: string; depth: number }) {
  const folder = useFolder(tree.workspaceId, path)
  const error = folder.error as ProtocolError | null
  if (error) {
    return (
      <Note depth={depth} danger>
        {error.message}
      </Note>
    )
  }
  if (!folder.data) return <Note depth={depth}>Loading…</Note>
  const { entries, truncated } = folder.data
  if (entries.length === 0) return <Note depth={depth}>Empty</Note>
  return (
    <>
      {entries.map((entry, index) => {
        const isFolder = entry.kind === 'folder'
        const expanded = isFolder && tree.open.includes(entry.path)
        const Icon = isFolder ? (expanded ? FolderOpen : Folder) : File
        const Chevron = expanded ? ChevronDown : ChevronRight
        const tabbed = tree.current ? tree.current === entry.path : depth === 0 && index === 0
        return (
          <Fragment key={entry.path}>
            <button
              type="button"
              role="treeitem"
              data-path={entry.path}
              data-ignored={entry.ignored || undefined}
              aria-level={depth + 1}
              aria-expanded={isFolder ? expanded : undefined}
              aria-selected={tree.shown === entry.path}
              tabIndex={tabbed ? 0 : -1}
              title={entry.ignored ? `${entry.path} (ignored by git)` : entry.path}
              onFocus={() => tree.onFocus(entry.path)}
              onClick={() => tree.onChoose(entry)}
              style={{ paddingLeft: `${depth * 0.75 + 0.25}rem` }}
              className={`flex w-full items-center gap-1.5 rounded py-0.5 pr-2 text-left hover:bg-fg/5 aria-selected:bg-accent/15 ${entry.ignored ? 'text-fg-muted' : ''}`}
            >
              {isFolder ? (
                <Chevron className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
              ) : (
                <span className="size-3.5 shrink-0" />
              )}
              <Icon className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
              <span className={`truncate ${entry.ignored ? 'opacity-70' : ''}`}>{entry.name}</span>
            </button>
            {expanded && (
              // biome-ignore lint/a11y/useSemanticElements: a tree's group, not a form's
              <div role="group">
                <Rows {...tree} path={entry.path} depth={depth + 1} />
              </div>
            )}
          </Fragment>
        )
      })}
      {truncated && <Note depth={depth}>More files aren’t listed.</Note>}
    </>
  )
}

/**
 * The workspace's files (All files): folders open as they're asked for, and a
 * file opens in the file tab. ↑ and ↓ move, → and ← open and close folders.
 */
export function FileTree({ workspace }: { workspace: Workspace }) {
  const { id } = workspace
  const open = useTreeState((state) => state.open[id]) ?? NONE
  const toggle = useTreeState((state) => state.toggle)
  const openView = useCenterTabs((state) => state.openView)
  const shown = useCenterTabs((state) =>
    state.tabs[id] === 'file' ? state.views[id]?.path : undefined,
  )
  const [current, setCurrent] = useState<string>()
  const list = useRef<HTMLDivElement>(null)

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])]
    const at = rows.indexOf(event.target as HTMLElement)
    const row = rows[at]
    if (!row) return
    const path = row.dataset.path ?? ''
    const expanded = row.getAttribute('aria-expanded')
    const to = (next: HTMLElement | undefined) => next?.focus()
    if (event.key === 'ArrowDown') to(rows[at + 1])
    else if (event.key === 'ArrowUp') to(rows[at - 1])
    else if (event.key === 'Home') to(rows[0])
    else if (event.key === 'End') to(rows.at(-1))
    else if (event.key === 'ArrowRight') {
      if (expanded === 'false') toggle(id, path, true)
      else if (expanded === 'true') to(rows[at + 1])
    } else if (event.key === 'ArrowLeft') {
      if (expanded === 'true') toggle(id, path, false)
      else to(rows.find((other) => other.dataset.path === parentOf(path)))
    } else return
    event.preventDefault()
  }

  // The row Tab reaches may since have been closed away with a folder above it.
  const above = current?.split('/').slice(0, -1) ?? []
  const closedAway = above.some((_, i) => !open.includes(above.slice(0, i + 1).join('/')))
  return (
    <div
      ref={list}
      role="tree"
      aria-label="Files"
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-y-auto text-sm"
    >
      <Rows
        workspaceId={id}
        path=""
        depth={0}
        open={open}
        shown={shown}
        current={closedAway ? undefined : current}
        onFocus={setCurrent}
        onChoose={(entry) => {
          if (entry.kind === 'folder') toggle(id, entry.path, !open.includes(entry.path))
          else openView(id, entry.path)
        }}
      />
    </div>
  )
}
