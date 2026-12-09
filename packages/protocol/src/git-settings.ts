/** Settings for branches, of new workspaces and archived ones. */

/** Put before a new workspace's branch name, such as `alex/`. Empty by default. */
export const BRANCH_PREFIX_SETTING = 'git.branchPrefix'
/**
 * How a renamed branch is laid out, such as `{type}/{ticketId}-{description}`. Empty means just
 * `{description}`. Parts that can't be filled in are left out, with their separator.
 */
export const BRANCH_TEMPLATE_SETTING = 'git.branchTemplate'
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

/** The parts a branch name template can use. */
export const BRANCH_TEMPLATE_FIELDS = ['type', 'ticketId', 'description'] as const
export type BranchTemplateField = (typeof BRANCH_TEMPLATE_FIELDS)[number]

/** The fields `template` uses, and any `{names}` it has that aren't fields. */
export function branchTemplateParts(template: string): {
  fields: Set<BranchTemplateField>
  unknown: string[]
} {
  const fields = new Set<BranchTemplateField>()
  const unknown: string[] = []
  for (const [, name = ''] of template.matchAll(/\{([^{}]*)\}/g)) {
    const field = BRANCH_TEMPLATE_FIELDS.find((f) => f === name)
    if (field) fields.add(field)
    else unknown.push(name)
  }
  return { fields, unknown }
}

/** Why `template` can't be used, or undefined if it's fine (or empty). */
export function branchTemplateProblem(template: string): string | undefined {
  if (template.trim() === '') return undefined
  const { fields, unknown } = branchTemplateParts(template)
  if (unknown.length > 0) {
    return `Unknown part {${unknown[0]}}. Use {type}, {ticketId} or {description}.`
  }
  if (!fields.has('description')) return 'Include {description}.'
  const sample = template
    .replace(/\{type\}/g, 'feat')
    .replace(/\{ticketId\}/g, 'ABC-1')
    .replace(/\{description\}/g, 'add-cart')
  return isBranchPrefix(sample) ? undefined : 'Git can’t use that as a branch name.'
}
