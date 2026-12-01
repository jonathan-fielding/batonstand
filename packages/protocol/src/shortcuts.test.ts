import { describe, expect, it } from 'vitest'
import {
  COMMAND_SHORTCUTS,
  FIXED_SHORTCUTS,
  formatShortcut,
  isShortcut,
  type KeyPress,
  MENU_COMMANDS,
  readOverrides,
  SHORTCUT_CATEGORIES,
  shortcutFor,
  shortcutFromKeys,
  shortcutProblem,
} from './shortcuts.ts'

/** The shortcut registry. */

const press = (code: string, key: string, modifiers: Partial<KeyPress> = {}): KeyPress => ({
  code,
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
})

describe('the registry', () => {
  it('gives every command keys it could be given', () => {
    for (const id of MENU_COMMANDS) {
      expect(isShortcut(COMMAND_SHORTCUTS[id].keys), id).toBe(true)
      expect(shortcutProblem(id, COMMAND_SHORTCUTS[id].keys, {}), id).toBeUndefined()
    }
  })

  it('gives no two commands the same keys', () => {
    const keys = MENU_COMMANDS.map((id) => COMMAND_SHORTCUTS[id].keys)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('puts everything in a known category, titles told apart', () => {
    const all = [...Object.values(COMMAND_SHORTCUTS), ...FIXED_SHORTCUTS]
    for (const { category } of all) expect(SHORTCUT_CATEGORIES).toContain(category)
    const names = all.map((s) => `${s.category}: ${s.title}`)
    expect(new Set(names).size).toBe(names.length)
  })

  it('writes keys as macOS does', () => {
    expect(formatShortcut('Shift+Cmd+D')).toBe('⇧⌘D')
    expect(formatShortcut('Ctrl+Alt+Shift+Cmd+Up')).toBe('⌃⌥⇧⌘↑')
    expect(formatShortcut('Shift+Cmd+Backspace')).toBe('⇧⌘⌫')
    expect(formatShortcut('Ctrl+Tab')).toBe('⌃Tab')
  })
})

describe('changing a shortcut', () => {
  it('reads a key press, by letter or else by place', () => {
    expect(shortcutFromKeys(press('KeyY', 'z', { metaKey: true }))).toBe('Cmd+Z')
    // ⌥ types something else; the key is still L.
    expect(shortcutFromKeys(press('KeyL', '¬', { metaKey: true, altKey: true }))).toBe('Alt+Cmd+L')
    expect(shortcutFromKeys(press('Digit1', '!', { metaKey: true, shiftKey: true }))).toBe(
      'Shift+Cmd+1',
    )
    expect(shortcutFromKeys(press('Slash', '?', { metaKey: true, shiftKey: true }))).toBe(
      'Shift+Cmd+/',
    )
    expect(shortcutFromKeys(press('ArrowUp', 'ArrowUp', { ctrlKey: true }))).toBe('Ctrl+Up')
    expect(shortcutFromKeys(press('F5', 'F5'))).toBe('F5')
    expect(shortcutFromKeys(press('MetaLeft', 'Meta', { metaKey: true }))).toBeUndefined()
  })

  it('wants ⌘ or ⌃, or a function key', () => {
    expect(isShortcut('Cmd+G')).toBe(true)
    expect(isShortcut('F2')).toBe(true)
    expect(isShortcut('G')).toBe(false)
    expect(isShortcut('Alt+Shift+G')).toBe(false)
    expect(isShortcut('Cmd+')).toBe(false)
    expect(isShortcut('Cmd+Escape')).toBe(false)
    expect(isShortcut('Cmd+Shift+G')).toBe(false)
  })

  it('refuses keys already in use, naming the command, and the system’s own', () => {
    expect(shortcutProblem('zen-mode', 'Cmd+K', {})).toBe('⌘K already does “Command palette”.')
    expect(shortcutProblem('zen-mode', 'Cmd+Q', {})).toContain('taken')
    // Free once the command that had them has others.
    expect(shortcutProblem('zen-mode', 'Cmd+K', { 'command-palette': 'Cmd+E' })).toBeUndefined()
    expect(shortcutProblem('zen-mode', 'Cmd+E', { 'command-palette': 'Cmd+E' })).toContain(
      'Command palette',
    )
  })

  it('takes the user’s keys over the default, ignoring what it can’t use', () => {
    const overrides = readOverrides({
      'zen-mode': 'Ctrl+Cmd+Z',
      'no-such-command': 'Cmd+E',
      'toggle-run': 'E',
      review: 7,
    })
    expect(overrides).toEqual({ 'zen-mode': 'Ctrl+Cmd+Z' })
    expect(shortcutFor('zen-mode', overrides)).toBe('Ctrl+Cmd+Z')
    expect(shortcutFor('toggle-run', overrides)).toBe('Cmd+R')
    expect(readOverrides(null)).toEqual({})
  })
})
