import type { MenuCommand } from '@batonstand/protocol'
import { useEffect, useRef } from 'react'

/**
 * The window's commands, asked for by the menu (and its shortcuts) or the command palette. Each
 * part of the window handles the ones it knows.
 */
const listeners = new Set<(command: MenuCommand) => void>()

export function dispatchCommand(command: MenuCommand): void {
  for (const listener of [...listeners]) listener(command)
}

/** Hands this window's menu items to whoever listens. Once, at the top. */
export function useMenuBridge(): void {
  useEffect(() => window.api.onMenuCommand(dispatchCommand), [])
}

/** Calls the latest `listener` for every command. */
export function useCommands(listener: (command: MenuCommand) => void): void {
  const latest = useRef(listener)
  latest.current = listener
  useEffect(() => {
    const handle = (command: MenuCommand) => latest.current(command)
    listeners.add(handle)
    return () => {
      listeners.delete(handle)
    }
  }, [])
}
