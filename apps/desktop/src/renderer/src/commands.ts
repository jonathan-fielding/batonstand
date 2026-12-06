import type { MenuAction } from '@batonstand/protocol'
import { useEffect, useRef } from 'react'

/**
 * The window's commands, asked for by the menu (and its shortcuts) or the command palette. Each
 * part of the window handles the ones it knows.
 */
const listeners = new Set<(command: MenuAction) => void>()

export function dispatchCommand(command: MenuAction): void {
  for (const listener of [...listeners]) listener(command)
}

/** Hands this window's menu items to whoever listens. Once, at the top. */
export function useMenuBridge(): void {
  useEffect(() => window.api.onMenuCommand(dispatchCommand), [])
}

/** Calls the latest `listener` for every command. */
export function useCommands(listener: (command: MenuAction) => void): void {
  const latest = useRef(listener)
  latest.current = listener
  useEffect(() => {
    const handle = (command: MenuAction) => latest.current(command)
    listeners.add(handle)
    return () => {
      listeners.delete(handle)
    }
  }, [])
}
