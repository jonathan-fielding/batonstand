/** Settings for branches, of new workspaces and archived ones. */

/** Put before a new workspace's branch name, such as `alex/`. Empty by default. */
export const BRANCH_PREFIX_SETTING = 'git.branchPrefix'
/** Rename a workspace's placeholder branch after its first message. On by default. */
export const AUTO_RENAME_SETTING = 'git.autoRenameBranches'
/** The user's "Branch rename preferences", added to the naming prompt. */
export const BRANCH_RENAME_PROMPT_SETTING = 'git.branchRenamePrompt'
/** Delete a workspace's local branch when it's archived. Off by default; a repository can differ. */
export const DELETE_BRANCH_SETTING = 'git.deleteBranchOnArchive'
/** Archive a workspace once its pull request is merged. Off by default; a repository can differ. */
export const ARCHIVE_ON_MERGE_SETTING = 'git.archiveOnMerge'

/** Whether branch names can start with `prefix` (git's rules for ref names). Empty is fine. */
export function isBranchPrefix(prefix: string): boolean {
  if (prefix === '') return true
  // biome-ignore lint/suspicious/noControlCharactersInRegex: git allows none of them
  if (/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|^[-/]|\/\//.test(prefix)) return false
  // Each part of the name; the last gets the workspace's name after it.
  const parts = `${prefix}x`.split('/')
  return parts.every((part) => !part.startsWith('.') && !part.endsWith('.lock'))
}
