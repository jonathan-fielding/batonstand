import { z } from 'zod'

/** Setting: the first-run introduction was finished or skipped, so it doesn't open by itself. */
export const INTRO_DONE_SETTING = 'general.introDone'

/** What the introduction asks of the machine: whether each tool it needs can be found. */
export const SystemCheck = z.object({
  claude: z.object({
    /** Where Claude Code was found; null when it wasn't. */
    path: z.string().nullable(),
    /** Why it can't be run, when a path chosen in Settings → Advanced is wrong. */
    problem: z.string().nullable(),
  }),
  git: z.object({
    /** The line `git --version` prints; null when git can't be run. */
    version: z.string().nullable(),
  }),
})
export type SystemCheck = z.infer<typeof SystemCheck>
