import { z } from 'zod'

/**
 * Spotlight testing: for projects that must run from the repository's own folder,
 * that folder follows a workspace, file for file, until Spotlight is stopped and what the folder
 * held before is put back.
 */

export const SpotlightLine = z.object({
  at: z.number(),
  level: z.enum(['info', 'warning', 'error']),
  text: z.string(),
})
export type SpotlightLine = z.infer<typeof SpotlightLine>

export const SpotlightStatus = z.object({
  /** The workspace the repository's folder is following; null while Spotlight is off. */
  workspaceId: z.string().nullable(),
  /** What happened, oldest first, since the app started. */
  lines: z.array(SpotlightLine),
})
export type SpotlightStatus = z.infer<typeof SpotlightStatus>

export const spotlightCommands = {
  /**
   * Makes the repository's folder follow a workspace. What the folder holds is saved first; if
   * it was following another workspace, it follows this one instead and that save is kept.
   */
  start: { input: z.object({ workspaceId: z.string() }), output: z.object({}) },
  /**
   * Stops following and puts the folder back as it was before, keeping a copy of anything
   * changed in it. With `leave`, the folder stays as it is, for when it can't be put back.
   */
  stop: {
    input: z.object({ repoId: z.string(), leave: z.boolean().optional() }),
    output: z.object({}),
  },
}
