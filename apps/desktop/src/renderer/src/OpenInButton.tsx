import type { OpenApp } from '@batonstand/protocol'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown } from 'lucide-react'
import { Fragment, useState } from 'react'
import { useCommands } from './commands.ts'
import { useCenterTabs } from './diffs.ts'
import { useOpenIn, useOpenInErrors } from './open-in.ts'
import { useShortcuts } from './shortcuts.ts'

const BUTTON = 'border border-border px-3 py-1 text-sm whitespace-nowrap hover:bg-fg/5'
const ITEM =
  'flex cursor-default items-center gap-2 rounded px-2 py-1 text-sm outline-none select-none data-highlighted:bg-fg/10'

/** The menu's groups, in the order the apps come in. */
const KINDS: OpenApp['kind'][] = ['editor', 'git', 'terminal', 'finder']

/**
 * Open in (⌘O), and the list to choose from (⇧⌘O): the workspace, or the file on screen, in
 * another app.
 */
export function OpenInButton({ workspaceId }: { workspaceId: string }) {
  const { apps, preferred, open, refresh } = useOpenIn(workspaceId)
  const error = useOpenInErrors((s) => s.errors[workspaceId])
  const shortcut = useShortcuts()
  const [listed, setListed] = useState(false)
  const file = useCenterTabs((s) =>
    s.tabs[workspaceId] === 'file' ? s.views[workspaceId]?.path : undefined,
  )
  const show = (listed: boolean) => {
    // An app may have been installed since the list was read.
    if (listed) refresh()
    setListed(listed)
  }
  useCommands((command) => {
    if (document.querySelector('dialog[open]')) return
    if (command === 'open-in-menu') show(true)
    else if (command === 'open-in' && preferred) void open(preferred)
  })
  if (!preferred) return null
  const what = file ? file.slice(file.lastIndexOf('/') + 1) : 'the workspace'
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <span className="flex">
        <button
          type="button"
          title={`Open ${what} in ${preferred.name} (${shortcut('open-in')})`}
          className={`${BUTTON} rounded-l-md`}
          onClick={() => void open(preferred)}
        >
          Open in {preferred.name}
        </button>
        <DropdownMenu.Root modal={false} open={listed} onOpenChange={show}>
          <DropdownMenu.Trigger
            aria-label="Choose an app to open in"
            title={`Choose an app (${shortcut('open-in-menu')})`}
            className={`${BUTTON} -ml-px rounded-r-md text-fg-muted`}
          >
            <ChevronDown className="size-3.5" aria-hidden />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              className="z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 overflow-y-auto rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
            >
              <DropdownMenu.Label className="max-w-64 truncate px-2 py-1 text-xs text-fg-muted">
                Open {what} in
              </DropdownMenu.Label>
              {KINDS.map((kind) => {
                const group = apps.filter((app) => app.kind === kind)
                if (group.length === 0) return null
                return (
                  <Fragment key={kind}>
                    {kind !== apps[0]?.kind && (
                      <DropdownMenu.Separator className="my-1 h-px bg-border" />
                    )}
                    {group.map((app) => (
                      <DropdownMenu.Item
                        key={app.id}
                        className={ITEM}
                        onSelect={() => void open(app)}
                      >
                        {app.name}
                        {app.id === preferred.id && (
                          <Check className="ml-auto size-3.5" aria-label="The one used" />
                        )}
                      </DropdownMenu.Item>
                    ))}
                  </Fragment>
                )
              })}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </span>
      {error && (
        <p role="alert" className="max-w-md text-right text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
