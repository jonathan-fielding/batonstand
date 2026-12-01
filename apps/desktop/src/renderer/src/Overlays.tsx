import type { Repo, Workspace } from '@batonstand/protocol'
import { useEffect } from 'react'
import { CommandPalette } from './CommandPalette.tsx'
import { useCommands } from './commands.ts'
import { QuickOpen } from './QuickOpen.tsx'
import { SearchFiles } from './SearchFiles.tsx'
import { useOverlay } from './search-overlay.ts'

const COMMANDS = {
  'command-palette': 'palette',
  'quick-open': 'quick-open',
  'search-files': 'search',
} as const

/** The palette (⌘K), quick open (⌘P) and search in files (⇧⌘F), one at a time. */
export function Overlays({
  workspace,
  workspaces,
  archived,
  repos,
}: {
  /** The one on screen. */
  workspace: Workspace | undefined
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const { overlay, open, close } = useOverlay()
  /** The workspace whose files can be searched. */
  const searchable =
    workspace && workspace.state !== 'initializing' && workspace.state !== 'archived'
      ? workspace
      : undefined
  useCommands((command) => {
    if (!(command in COMMANDS)) return
    const wanted = COMMANDS[command as keyof typeof COMMANDS]
    // Its own shortcut closes a dialog again.
    if (wanted === overlay) return close()
    // Another dialog in front takes the keyboard.
    if (!overlay && document.querySelector('dialog[open]')) return
    if (wanted !== 'palette' && !searchable) return
    open(wanted)
  })
  // A file dialog has nothing to show once its workspace is gone.
  const stranded = overlay !== null && overlay !== 'palette' && !searchable
  useEffect(() => {
    if (stranded) close()
  }, [stranded, close])

  if (overlay === 'palette') {
    return (
      <CommandPalette
        workspace={workspace}
        workspaces={workspaces}
        archived={archived}
        repos={repos}
      />
    )
  }
  if (!searchable) return null
  if (overlay === 'quick-open') return <QuickOpen key={searchable.id} workspace={searchable} />
  if (overlay === 'search') return <SearchFiles key={searchable.id} workspace={searchable} />
  return null
}
