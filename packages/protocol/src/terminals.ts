import { z } from 'zod'

/** Terminals per workspace. */
export const MAX_TERMINALS = 5

export const TerminalSize = z.object({
  cols: z.int().min(2).max(1000),
  rows: z.int().min(1).max(1000),
})
export type TerminalSize = z.infer<typeof TerminalSize>

/** A terminal tab of a workspace. */
export const TerminalTab = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** 1 for “Terminal”, 2 for “Terminal 2”, and so on: the lowest free when it was made. */
  number: z.int().min(1),
  /** The shell is alive. It isn't after it exits, or before it's opened after a restart. */
  running: z.boolean(),
  /** The command running in it, as typed (zsh only). */
  command: z.string().optional(),
  /** The program that command runs, for the tab's title. */
  program: z.string().optional(),
  /** The last command's exit code. */
  lastExit: z.int().optional(),
  /** Set on the terminal of an action ("Run" or one of the repository's), not a shell. */
  action: z
    .object({
      id: z.string(),
      state: z.enum(['running', 'stopping', 'stopped']),
      /** How it ended, once it has by itself. */
      exitCode: z.int().optional(),
    })
    .optional(),
})
export type TerminalTab = z.infer<typeof TerminalTab>

/** What the `terminals.output` stream sends. */
export const TerminalOutput = z.discriminatedUnion('kind', [
  /** Everything to show so far, at this size: sent first, replacing whatever is shown. */
  z.object({ kind: z.literal('snapshot'), data: z.string(), ...TerminalSize.shape }),
  /** More output. */
  z.object({ kind: z.literal('data'), data: z.string() }),
])
export type TerminalOutput = z.infer<typeof TerminalOutput>
