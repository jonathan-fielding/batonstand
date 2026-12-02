/**
 * Setting ("Advanced"): the Claude Code program to run, as a path. Empty or unset means the
 * one found on the login shell's PATH, then in the usual install places.
 */
export const CLAUDE_EXECUTABLE_SETTING = 'claude.executable'

/** Setting ("Advanced"): how many lines of history a terminal keeps. */
export const TERMINAL_SCROLLBACK_SETTING = 'terminal.scrollback'

export const DEFAULT_SCROLLBACK = 5000
export const MIN_SCROLLBACK = 500
export const MAX_SCROLLBACK = 100_000

/** The stored scrollback as a usable number: whole, and within the limits. */
export function parseScrollback(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SCROLLBACK
  return Math.min(MAX_SCROLLBACK, Math.max(MIN_SCROLLBACK, Math.round(value)))
}

/** The stored Claude Code path, trimmed; undefined when none is chosen. */
export function parseClaudeExecutable(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}
