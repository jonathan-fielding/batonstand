import { z } from 'zod'

/**
 * Every keyboard shortcut: the app menu's, which can be changed, and the ones that
 * belong to a part of the window, which can't. The menu, the settings page and the hints in
 * the window all read this.
 */

export const SHORTCUT_CATEGORIES = [
  'General',
  'Navigation',
  'Workspace',
  'Chat',
  'Code review',
  'Terminal',
  'View',
] as const
export type ShortcutCategory = (typeof SHORTCUT_CATEGORIES)[number]

interface CommandShortcut {
  category: ShortcutCategory
  title: string
  /** The default: an Electron accelerator, modifiers in the order Ctrl, Alt, Shift, Cmd. */
  keys: string
}

const command = (category: ShortcutCategory, title: string, keys: string): CommandShortcut => ({
  category,
  title,
  keys,
})

/** Menu items whose work happens in the window, and their shortcuts. Listed as shown. */
export const COMMAND_SHORTCUTS = {
  'command-palette': command('General', 'Command palette', 'Cmd+K'),
  'open-settings': command('General', 'Settings', 'Cmd+,'),
  'shortcuts-help': command('General', 'Keyboard shortcuts', 'Alt+Cmd+/'),

  'quick-open': command('Navigation', 'Quick open file', 'Cmd+P'),
  'search-files': command('Navigation', 'Search in files', 'Shift+Cmd+F'),
  'navigate-back': command('Navigation', 'Go back', 'Cmd+['),
  'navigate-forward': command('Navigation', 'Go forward', 'Cmd+]'),
  'open-dashboard': command('Navigation', 'Go to Dashboard', 'Shift+Cmd+H'),
  'new-chat': command('Navigation', 'New chat tab', 'Cmd+T'),
  'close-tab': command('Navigation', 'Close tab', 'Cmd+W'),
  'reopen-tab': command('Navigation', 'Reopen closed tab', 'Shift+Cmd+T'),
  'next-tab': command('Navigation', 'Next tab', 'Ctrl+Tab'),
  'previous-tab': command('Navigation', 'Previous tab', 'Ctrl+Shift+Tab'),
  'add-repository': command('Navigation', 'Add repository', 'Alt+Cmd+A'),

  'new-workspace': command('Workspace', 'New workspace', 'Cmd+N'),
  'new-workspace-from': command(
    'Workspace',
    'New workspace from a pull request, branch or issue',
    'Shift+Cmd+N',
  ),
  'next-workspace': command('Workspace', 'Next workspace', 'Alt+Cmd+Down'),
  'previous-workspace': command('Workspace', 'Previous workspace', 'Alt+Cmd+Up'),
  'workspace-1': command('Workspace', 'Switch to workspace 1', 'Cmd+1'),
  'workspace-2': command('Workspace', 'Switch to workspace 2', 'Cmd+2'),
  'workspace-3': command('Workspace', 'Switch to workspace 3', 'Cmd+3'),
  'workspace-4': command('Workspace', 'Switch to workspace 4', 'Cmd+4'),
  'workspace-5': command('Workspace', 'Switch to workspace 5', 'Cmd+5'),
  'workspace-6': command('Workspace', 'Switch to workspace 6', 'Cmd+6'),
  'workspace-7': command('Workspace', 'Switch to workspace 7', 'Cmd+7'),
  'workspace-8': command('Workspace', 'Switch to workspace 8', 'Cmd+8'),
  'workspace-9': command('Workspace', 'Switch to workspace 9', 'Cmd+9'),
  'open-in': command('Workspace', 'Open in app', 'Cmd+O'),
  'open-in-menu': command('Workspace', 'Choose an app to open in', 'Shift+Cmd+O'),
  'toggle-run': command('Workspace', 'Run or stop', 'Cmd+R'),
  'open-localhost': command('Workspace', 'Open preview', 'Shift+Cmd+B'),
  'commit-and-push': command('Workspace', 'Commit and push', 'Shift+Cmd+Y'),
  'create-pull-request': command('Workspace', 'Create pull request', 'Shift+Cmd+P'),
  'open-pull-request': command('Workspace', 'Open pull request', 'Shift+Cmd+G'),
  'merge-pull-request': command('Workspace', 'Merge pull request', 'Shift+Cmd+M'),
  'fix-errors': command('Workspace', 'Fix errors', 'Shift+Cmd+X'),
  'pull-latest': command('Workspace', 'Pull latest from target', 'Shift+Cmd+U'),
  'archive-workspace': command('Workspace', 'Archive workspace', 'Shift+Cmd+A'),

  'focus-chat': command('Chat', 'Focus the message box', 'Cmd+L'),
  'find-in-chat': command('Chat', 'Find in chat', 'Cmd+F'),
  'add-attachment': command('Chat', 'Add attachment', 'Cmd+U'),
  'model-picker': command('Chat', 'Choose model and effort', 'Cmd+/'),
  'cycle-effort': command('Chat', 'Next effort level', 'Shift+Cmd+/'),
  'stop-chat': command('Chat', 'Stop Claude', 'Shift+Cmd+Backspace'),
  'fork-chat': command('Chat', 'Fork chat to a new tab', 'Alt+Cmd+Return'),
  'next-attention': command('Chat', 'Next chat needing attention', 'Alt+Cmd+L'),

  'toggle-diff': command('Code review', 'Open the diff', 'Shift+Cmd+D'),
  review: command('Code review', 'Review the diff', 'Shift+Cmd+R'),
  'next-comment': command('Code review', 'Next comment', 'Alt+Cmd+J'),
  'previous-comment': command('Code review', 'Previous comment', 'Alt+Cmd+K'),

  'toggle-terminal': command('Terminal', 'Terminal', 'Cmd+J'),
  'toggle-big-terminal': command('Terminal', 'Big terminal', 'Alt+Cmd+T'),

  'toggle-sidebar': command('View', 'Toggle left sidebar', 'Cmd+B'),
  'toggle-right-panel': command('View', 'Toggle right sidebar', 'Alt+Cmd+B'),
  'zen-mode': command('View', 'Toggle zen mode', 'Cmd+.'),
}

/** Menu items whose work happens in the window. */
export type MenuCommand = keyof typeof COMMAND_SHORTCUTS
export const MENU_COMMANDS = Object.keys(COMMAND_SHORTCUTS) as MenuCommand[]
/** Anything the menu asks of the window: some items have no shortcut. */
export type MenuAction = MenuCommand | 'find-plugins' | 'update-plugins' | 'show-introduction'

/** Keys a part of the window, or macOS, takes for itself: listed, not changeable. */
export const FIXED_SHORTCUTS: readonly CommandShortcut[] = [
  command('General', 'Quit', 'Cmd+Q'),
  command('General', 'Close window', 'Shift+Cmd+W'),
  command('General', 'Next tab in the command palette', 'Tab'),
  command('General', 'Previous tab in the command palette', 'Shift+Tab'),

  command('Workspace', 'Create-from picker, while making a workspace', 'Cmd+I'),

  command('Chat', 'Send message', 'Return'),
  command('Chat', 'New line', 'Shift+Return'),
  command('Chat', 'Queue or steer instead, while Claude works', 'Cmd+Return'),
  command('Chat', 'Plan mode, while typing', 'Shift+Tab'),
  command('Chat', 'Approve tool request', 'Return'),
  command('Chat', 'Deny tool request', 'Backspace'),
  command('Chat', 'Always allow the tool', 'Cmd+Return'),
  command('Chat', 'Approve plan', 'Shift+Cmd+Return'),
  command('Chat', 'Send an answer or plan feedback', 'Cmd+Return'),
  command('Chat', 'Expand all tool calls', 'Ctrl+O'),
  command('Chat', 'Older match, in find', 'Return'),
  command('Chat', 'Newer match, in find', 'Shift+Return'),
  command('Chat', 'Older match again, in find', 'Cmd+G'),

  command('Code review', 'Next file in the diff', 'Down'),
  command('Code review', 'Previous file in the diff', 'Up'),
  command('Code review', 'Close the diff, from the file list', 'Escape'),
  command('Code review', 'Mark file as viewed', 'Ctrl+V'),
  command('Code review', 'Save a comment', 'Cmd+Return'),

  command('Terminal', 'New terminal tab, in a terminal', 'Cmd+T'),
  command('Terminal', 'Close terminal tab, in a terminal', 'Cmd+W'),
  command('Terminal', 'Clear scrollback', 'Cmd+K'),
  command('Terminal', 'Find in terminal', 'Cmd+F'),
  command('Terminal', 'Delete line', 'Cmd+Backspace'),
  command('Terminal', 'Back one word', 'Alt+Left'),
  command('Terminal', 'Forward one word', 'Alt+Right'),
  command('Terminal', 'Start of line', 'Cmd+Left'),
  command('Terminal', 'End of line', 'Cmd+Right'),

  command('View', 'Zoom in', 'Cmd+Plus'),
  command('View', 'Zoom out', 'Cmd+-'),
  command('View', 'Actual size', 'Cmd+0'),
  command('View', 'Full screen', 'Ctrl+Cmd+F'),
  command('View', 'Reload the window', 'Alt+Cmd+R'),
]

/** Where the user's changes are stored: command → accelerator. */
export const KEYBOARD_SHORTCUTS_SETTING = 'keyboard.shortcuts'

const NAMED_KEYS = ['Up', 'Down', 'Left', 'Right', 'Return', 'Backspace', 'Delete', 'Tab', 'Space']
const FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/
const ACCELERATOR = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Cmd\+)?(.+)$/

/** Whether it can be a command's shortcut: a key with ⌘ or ⌃, or a function key. */
export function isShortcut(keys: string): boolean {
  const [, ctrl, , , cmd, key = ''] = ACCELERATOR.exec(keys) ?? []
  const known =
    /^[A-Z0-9,./;'[\]\\`=-]$/.test(key) || NAMED_KEYS.includes(key) || FUNCTION_KEY.test(key)
  return known && (Boolean(ctrl || cmd) || FUNCTION_KEY.test(key))
}

export const ShortcutOverrides = z.partialRecord(
  z.enum(MENU_COMMANDS as [MenuCommand, ...MenuCommand[]]),
  z.string().max(40).refine(isShortcut),
)
export type ShortcutOverrides = z.infer<typeof ShortcutOverrides>

/** The user's changes out of a stored value: whatever in it isn't one is left out. */
export function readOverrides(value: unknown): ShortcutOverrides {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      ([id, keys]) =>
        Object.hasOwn(COMMAND_SHORTCUTS, id) && typeof keys === 'string' && isShortcut(keys),
    ),
  )
}

export const shortcutFor = (id: MenuCommand, overrides: ShortcutOverrides = {}): string =>
  overrides[id] ?? COMMAND_SHORTCUTS[id].keys

/** macOS's and the menu's own, which a command can't take. */
const RESERVED = new Set([
  'Cmd+Q',
  'Cmd+H',
  'Alt+Cmd+H',
  'Cmd+M',
  'Cmd+C',
  'Cmd+V',
  'Cmd+X',
  'Cmd+A',
  'Cmd+Z',
  'Shift+Cmd+Z',
  'Shift+Cmd+W',
  'Alt+Cmd+R',
  'Alt+Shift+Cmd+R',
  'Alt+Cmd+I',
  'Cmd+0',
  'Cmd+=',
  'Shift+Cmd+=',
  'Cmd+-',
  'Ctrl+Cmd+F',
  'Cmd+Tab',
  'Cmd+Space',
])

/** Why a command can't have these keys, or undefined if it can. */
export function shortcutProblem(
  id: MenuCommand,
  keys: string,
  overrides: ShortcutOverrides,
): string | undefined {
  if (!isShortcut(keys)) return 'Use ⌘ or ⌃ with a key, or a function key.'
  if (RESERVED.has(keys)) return `${formatShortcut(keys)} is taken by macOS or the app.`
  const other = MENU_COMMANDS.find((o) => o !== id && shortcutFor(o, overrides) === keys)
  if (other) {
    return `${formatShortcut(keys)} already does “${COMMAND_SHORTCUTS[other].title}”.`
  }
  return undefined
}

const SYMBOLS: Record<string, string> = {
  Ctrl: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  Cmd: '⌘',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  Return: '↵',
  Backspace: '⌫',
  Delete: '⌦',
  Escape: 'Esc',
  Plus: '+',
}

/** As macOS writes it: `Shift+Cmd+D` → `⇧⌘D`. */
export function formatShortcut(keys: string): string {
  return keys
    .split('+')
    .map((part) => SYMBOLS[part] ?? part)
    .join('')
}

/** What a key press says, as much of a browser's `KeyboardEvent` as is needed. */
export interface KeyPress {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Keys named by where they are, for when ⌥ or ⇧ changes what they type. */
const CODES: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Return',
  NumpadEnter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  Space: 'Space',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
  Equal: '=',
  Minus: '-',
}

/** The accelerator a key press makes; undefined while only modifiers are down. */
export function shortcutFromKeys(press: KeyPress): string | undefined {
  // The letter typed, so other layouts than QWERTY get their own; ⌥ types other things.
  const letter = !press.altKey && /^[a-z]$/i.test(press.key) ? press.key.toUpperCase() : undefined
  const key =
    letter ??
    CODES[press.code] ??
    /^(?:Key|Digit)(.)$/.exec(press.code)?.[1] ??
    (FUNCTION_KEY.test(press.code) ? press.code : undefined)
  if (!key) return undefined
  const modifiers = [
    press.ctrlKey && 'Ctrl',
    press.altKey && 'Alt',
    press.shiftKey && 'Shift',
    press.metaKey && 'Cmd',
  ].filter(Boolean)
  return [...modifiers, key].join('+')
}
