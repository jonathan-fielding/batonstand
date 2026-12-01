import {
  formatShortcut,
  KEYBOARD_SHORTCUTS_SETTING,
  type MenuCommand,
  readOverrides,
  shortcutFor,
} from '@batonstand/protocol'
import { useCallback, useEffect, useMemo } from 'react'
import { useSetting } from './settings.ts'

/** The user's changes to the shortcuts; none until they're read. */
export function useShortcutOverrides() {
  const { data } = useSetting(KEYBOARD_SHORTCUTS_SETTING)
  return useMemo(() => readOverrides(data), [data])
}

/** What a command's shortcut is now, as written: for hints beside what it does. */
export function useShortcuts(): (id: MenuCommand) => string {
  const overrides = useShortcutOverrides()
  return useCallback((id) => formatShortcut(shortcutFor(id, overrides)), [overrides])
}

/** Keeps the app menu's shortcuts as the user set them. Once, at the top. */
export function useSyncShortcuts(): void {
  const { data } = useSetting(KEYBOARD_SHORTCUTS_SETTING)
  useEffect(() => {
    if (data !== undefined) window.api.setShortcuts(readOverrides(data))
  }, [data])
}
