import { z } from 'zod'

/** A repository's scripts and actions. */

/** How actions run across a repository's workspaces: side by side, or one at a time. */
export const RUN_MODES = ['concurrent', 'nonconcurrent'] as const
export const RunMode = z.enum(RUN_MODES)
export type RunMode = z.infer<typeof RunMode>

/** The id the run script goes by among a repository's actions. */
export const RUN_SCRIPT_ACTION = 'run'

export const MAX_ACTIONS = 20
export const Script = z.string().max(64 * 1024)

/** A command of the repository's own, run from the scripts panel. */
export const RunAction = z.object({
  id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .refine((id) => id !== RUN_SCRIPT_ACTION, 'that id belongs to the run script'),
  name: z.string().trim().min(1).max(60),
  command: Script.refine((command) => command.trim() !== '', 'an action needs a command'),
})
export type RunAction = z.infer<typeof RunAction>

/** What can be run in a repository's workspaces: its run script first, then its actions. */
export function runnable(repo: {
  runScript: string | null
  actions: readonly RunAction[]
}): RunAction[] {
  const script = repo.runScript?.trim()
  return [
    ...(script
      ? [{ id: RUN_SCRIPT_ACTION, name: 'Run script', command: repo.runScript as string }]
      : []),
    ...repo.actions,
  ]
}
