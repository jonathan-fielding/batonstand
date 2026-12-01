/**
 * The theme tokens: the fixed list a theme can set, and the values of the app's own
 * light and dark themes, which fill in whatever a theme leaves out. Adding a token is
 * compatible; renaming one needs an entry in `TOKEN_ALIASES`.
 */

export const SCHEMA_VERSION = 1

export const UI_TOKENS = [
  'bg',
  'bg-elevated',
  'fg',
  'fg-muted',
  'border',
  'accent',
  'danger',
  'warning',
  'success',
] as const
export type UiToken = (typeof UI_TOKENS)[number]
export type UiTokens = Record<UiToken, string>

export const DIFF_TOKENS = ['added-bg', 'removed-bg', 'added-fg', 'removed-fg'] as const
export type DiffToken = (typeof DIFF_TOKENS)[number]
export type DiffTokens = Record<DiffToken, string>

export const TERMINAL_TOKENS = ['background', 'foreground', 'cursor'] as const
export type TerminalToken = (typeof TERMINAL_TOKENS)[number]

/** The terminal's sixteen colours, in the order of a theme's `ansi` list. */
export const ANSI_COLORS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const

export type Appearance = 'light' | 'dark'

/** A theme with every token settled. */
export interface ThemeColors {
  ui: UiTokens
  diff: DiffTokens
  terminal: Record<TerminalToken, string> & { ansi: string[] }
  /** Names of fonts installed on this Mac; null leaves the app's own. */
  fonts: { ui: string | null; mono: string | null }
}

/** Former token names, by group: `{ ui: { 'old-name': 'new-name' } }`. */
export const TOKEN_ALIASES: Partial<
  Record<'ui' | 'diff' | 'terminal', Readonly<Record<string, string>>>
> = {}

/** The sixteen colours xterm.js uses when told nothing. */
const ANSI = [
  '#2e3436',
  '#cc0000',
  '#4e9a06',
  '#c4a000',
  '#3465a4',
  '#75507b',
  '#06989a',
  '#d3d7cf',
  '#555753',
  '#ef2929',
  '#8ae234',
  '#fce94f',
  '#729fcf',
  '#ad7fa8',
  '#34e2e2',
  '#eeeeec',
]

function theme(ui: UiTokens): ThemeColors {
  return {
    ui,
    // The line backgrounds are the status colours at 15%.
    diff: {
      'added-bg': `${ui.success}26`,
      'removed-bg': `${ui.danger}26`,
      'added-fg': ui.success,
      'removed-fg': ui.danger,
    },
    terminal: { background: ui.bg, foreground: ui.fg, cursor: ui.fg, ansi: ANSI },
    fonts: { ui: null, mono: null },
  }
}

export const DEFAULT_THEMES: Record<Appearance, ThemeColors> = {
  dark: theme({
    bg: '#16171b',
    'bg-elevated': '#1e2025',
    fg: '#e4e5e9',
    'fg-muted': '#9a9ca6',
    border: '#2d3037',
    accent: '#6e9bff',
    danger: '#f06a6a',
    warning: '#e9b44c',
    success: '#4fc47f',
  }),
  light: theme({
    bg: '#ffffff',
    'bg-elevated': '#f5f5f7',
    fg: '#1c1d21',
    'fg-muted': '#5f616b',
    border: '#dcdde2',
    accent: '#2f6bec',
    danger: '#c93838',
    warning: '#9a6400',
    success: '#1d7f45',
  }),
}
