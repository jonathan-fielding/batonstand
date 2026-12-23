import type { Workspace } from '@batonstand/protocol'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useChangeCommand } from './changes.ts'
import { groupSuggestions } from './group-suggestion.ts'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { BUTTON, PRIMARY } from './ui.tsx'

/**
 * Where people meet changes: one definition, a short explainer, and a note on the Dashboard
 * until it's dismissed.
 */

/** The one sentence every place uses to say what a change is. */
export const CHANGE_DEFINITION =
  'A change is one goal carried out across one or more workspaces: an agent in each, one shared set of notes, linked pull requests.'

export const useChangeIntro = create<{
  open: boolean
  setOpen(open: boolean): void
}>()((set) => ({ open: false, setOpen: (open) => set({ open }) }))

/** Whether the note on the Dashboard was dismissed, remembered across restarts. */
export const useChangeNote = create<{ dismissed: boolean; dismiss(): void }>()(
  persist((set) => ({ dismissed: false, dismiss: () => set({ dismissed: true }) }), {
    name: 'batonstand.change-note',
    version: 1,
  }),
)

export function ChangeIntroDialog() {
  const { open, setOpen } = useChangeIntro()
  if (!open) return null
  return (
    <ConfirmDialog
      title="What's a change?"
      confirmLabel="Start a change"
      wide
      onCancel={() => setOpen(false)}
      onConfirm={() => {
        setOpen(false)
        useNewChangeDialog.getState().show()
      }}
    >
      <p>{CHANGE_DEFINITION}</p>
      <ul className="flex list-disc flex-col gap-1.5 pl-5">
        <li>
          <b>Use one when work spans repositories</b>, such as a new endpoint in the API and the
          page that calls it.
        </li>
        <li>
          <b>You talk to them together.</b> The coordinator chat sends your message to every agent,
          or to one. Other chats can ask about the whole change.
        </li>
        <li>
          <b>They share notes.</b> The contract between repositories lives in one place every agent
          reads.
        </li>
        <li>
          <b>You ship them together.</b> One pull request per repository, each linking to the
          others, with the order to merge them in.
        </li>
      </ul>
      <p className="text-xs text-fg-muted">
        Every piece of work is a change. One with a single workspace looks and works like a
        workspace; it grows into a change of several when you add another.
      </p>
    </ConfirmDialog>
  )
}

/** Branches the user said not to suggest a change for, remembered across restarts. */
export const useTurnedDown = create<{ branches: string[]; turnDown(branch: string): void }>()(
  persist(
    (set) => ({
      branches: [],
      turnDown: (branch) => set((s) => ({ branches: [...s.branches, branch] })),
    }),
    { name: 'batonstand.change-suggestions', version: 1 },
  ),
)

/** Offers to group workspaces in different repositories that share a branch name. */
export function GroupSuggestion({ workspaces }: { workspaces: Workspace[] }) {
  const { branches, turnDown } = useTurnedDown()
  const group = useChangeCommand('changes.group')
  const [first] = groupSuggestions(workspaces, branches)
  if (!first) return null
  return (
    <aside
      aria-label="Group into a change"
      className="mx-1 mb-2 flex flex-col gap-1.5 rounded-lg border border-accent/40 bg-accent/5 p-2 text-xs"
    >
      <p>
        <b>{first.workspaces.map((w) => w.name).join(' and ')}</b> are on{' '}
        <code>{first.branch}</code>. Group them into a change?
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={group.isPending}
          onClick={() => group.mutate({ workspaceIds: first.workspaces.map((w) => w.id) })}
          className="rounded-md border border-accent bg-accent px-2 py-0.5 text-on-accent hover:opacity-90 disabled:opacity-50"
        >
          Group them
        </button>
        <button
          type="button"
          onClick={() => useChangeIntro.getState().setOpen(true)}
          className="rounded-md border border-border px-2 py-0.5 hover:bg-fg/5"
        >
          What’s a change?
        </button>
        <button
          type="button"
          onClick={() => turnDown(first.branch)}
          className="ml-auto text-fg-muted hover:text-fg"
        >
          Not now
        </button>
      </div>
    </aside>
  )
}

/** A note at the top of the Dashboard, for those who haven't met changes yet. */
export function ChangeNote() {
  const { dismissed, dismiss } = useChangeNote()
  if (dismissed) return null
  return (
    <aside
      aria-label="About changes"
      className="mx-6 mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-accent/40 bg-accent/5 px-3 py-2 text-sm"
    >
      <span className="text-accent">◆</span>
      <p className="min-w-0 flex-1">
        <b>New: changes.</b> Work that spans repositories, as one thing: an agent in each, shared
        notes and linked pull requests.
      </p>
      <button
        type="button"
        className={PRIMARY}
        onClick={() => useNewChangeDialog.getState().show()}
      >
        Start a change
      </button>
      <button
        type="button"
        className={BUTTON}
        onClick={() => useChangeIntro.getState().setOpen(true)}
      >
        How it works
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismiss}
        className="rounded px-1.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        ×
      </button>
    </aside>
  )
}
