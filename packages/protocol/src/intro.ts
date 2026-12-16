import { z } from 'zod'

/** Setting: the first-run introduction was finished or skipped, so it doesn't open by itself. */
export const INTRO_DONE_SETTING = 'general.introDone'

/** What the introduction asks of the machine: whether each tool it needs can be found. */
export const SystemCheck = z.object({
  claude: z.object({
    /** Where Claude Code was found; null when it wasn't. */
    path: z.string().nullable(),
    /**
     * Whether a login or API key was found: an API key from Settings or the shell, or Claude
     * Code's own login. False means none was seen, not that Claude Code would refuse.
     */
    signedIn: z.boolean(),
    /** Why it can't be run, when a path chosen in Settings → Advanced is wrong. */
    problem: z.string().nullable(),
  }),
  git: z.object({
    /** The line `git --version` prints; null when git can't be run. */
    version: z.string().nullable(),
    /** `user.name` and `user.email` as git sees them; null when not set. Commits need both. */
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
})
export type SystemCheck = z.infer<typeof SystemCheck>

/** Folders under the usual places for code that hold a git repository the app doesn't have yet. */
export const FolderSuggestions = z.object({
  folders: z.array(z.object({ path: z.string(), name: z.string() })),
})

/** What's worth knowing about a repository before the first workspace is made in it. */
export const RepoHealth = z.object({
  /** It has a commit: workspaces branch from one. */
  hasCommits: z.boolean(),
  hasRemote: z.boolean(),
  /** Files changed or untracked in the checkout. */
  hasUncommittedChanges: z.boolean(),
  /** A command that installs what the project needs, when it has no setup script yet. */
  setupSuggestion: z.string().nullable(),
})
export type RepoHealth = z.infer<typeof RepoHealth>
export type FolderSuggestions = z.infer<typeof FolderSuggestions>

/** The name and email git puts on commits. */
export const GitIdentity = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(200),
  email: z
    .string()
    .trim()
    .max(320)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter an email address, such as you@example.com.'),
})
export type GitIdentity = z.infer<typeof GitIdentity>
