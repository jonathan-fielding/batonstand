import type { KeyboardEvent } from 'react'

/** ← → Home and End on a tab list: to another tab, which is chosen, as tabs usually go. */
export function tabListKeys(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
  const at = tabs.indexOf(event.target as HTMLElement)
  if (at === -1) return
  const to = {
    ArrowLeft: (at - 1 + tabs.length) % tabs.length,
    ArrowRight: (at + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  }[event.key]
  if (to === undefined) return
  event.preventDefault()
  tabs[to]?.click()
  tabs[to]?.focus()
}
