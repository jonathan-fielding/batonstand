import type { MenuCommand } from '@batonstand/protocol'

/**
 * The workspaces the sidebar lists, top to bottom, as it lists them now: grouped, filtered and
 * sorted, and without those in closed groups.
 */
export const shownWorkspaceIds = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      // A change closed in the sidebar is one stop, as its page.
      'button[data-row][data-id], li[data-change][data-collapsed]',
    ),
  ].map((row) => (row.dataset.change ? `change:${row.dataset.change}` : (row.dataset.id ?? '')))

/** The workspace ⌘1–9 or ⌥⌘↑/↓ goes to, from those listed and the one on screen. */
export function workspaceFor(
  command: MenuCommand,
  listed: readonly string[],
  current: string | undefined,
): string | undefined {
  const numbered = /^workspace-(\d)$/.exec(command)?.[1]
  if (numbered) return listed[Number(numbered) - 1]
  const step = command === 'next-workspace' ? 1 : -1
  const at = current === undefined ? -1 : listed.indexOf(current)
  // From nowhere in the list: its start going down, its end going up.
  if (at === -1) return listed.at(step === 1 ? 0 : -1)
  return listed[(at + step + listed.length) % listed.length]
}
