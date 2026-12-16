import { z } from 'zod'

/**
 * A repository's (or project's) own instructions, added to the app's wording for one action.
 * What a repository leaves empty follows the app-wide setting, if there is one.
 */
export const REPO_PROMPT_KEYS = [
  'general',
  'createPullRequest',
  'fixChecks',
  'resolveConflicts',
  'branchRename',
  'review',
] as const
export const RepoPromptKey = z.enum(REPO_PROMPT_KEYS)
export type RepoPromptKey = z.infer<typeof RepoPromptKey>

export const MAX_REPO_PROMPT_LENGTH = 20_000

/** The instructions by action; a missing one follows the app's settings. */
export const RepoPrompts = z.partialRecord(RepoPromptKey, z.string().max(MAX_REPO_PROMPT_LENGTH))
export type RepoPrompts = z.infer<typeof RepoPrompts>

/** The instructions to use: the repository's own if it has some, otherwise the app-wide ones. */
export function repoPrompt(
  prompts: Partial<Record<string, string>> | undefined,
  key: RepoPromptKey,
  appWide?: string,
): string | undefined {
  return prompts?.[key]?.trim() || appWide?.trim() || undefined
}
