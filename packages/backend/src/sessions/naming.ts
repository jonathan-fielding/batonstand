import type { Logger } from '@batonstand/logger'
import {
  AUTO_RENAME_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_SETTING,
  type BranchTemplateField,
  branchTemplateParts,
  branchTemplateProblem,
  repoPrompt,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { gitOperation } from '../git/busy.ts'
import { git } from '../git/git.ts'
import { type Checkout, checkoutsOf } from '../workspaces/checkouts.ts'
import { existingBranches } from '../workspaces/create.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type SessionRow = NonNullable<ReturnType<Database['reads']['getSession']>>

/** Asks a model for text: `prompt` is the request, `systemPrompt` the job. */
export type GenerateText = (request: {
  prompt: string
  systemPrompt: string
  cwd: string
  /** A small, quick model unless said. */
  model?: string
  timeoutMs?: number
}) => Promise<string>

/** Branches start as the workspace's name, after the branch prefix. */
export function isPlaceholderBranch(workspace: Pick<WorkspaceRow, 'branch' | 'name'>): boolean {
  return workspace.branch === workspace.name || workspace.branch.endsWith(`/${workspace.name}`)
}

export const NAMING_SYSTEM_PROMPT = `You name pieces of work for a developer. You get the first message they sent to a coding agent. Reply with exactly two lines and nothing else:
branch: <a git branch name: 2 to 5 lowercase English words joined by hyphens, saying what the work is, like fix-login-redirect>
title: <a short title for the chat, at most 6 words, in sentence case, without a full stop>
Don't add a prefix, quotes or punctuation of your own. If the message doesn't say what the work is, still pick a short, plain name.`

/** The system prompt, asking also for the template's `type` and `ticket` if it uses them. */
export function namingSystemPrompt(fields: ReadonlySet<BranchTemplateField> = new Set()): string {
  const extra: string[] = []
  if (fields.has('type')) {
    extra.push(
      'type: <one lowercase word for the kind of work, such as feat, fix, chore, docs, refactor, test or perf>',
    )
  }
  if (fields.has('ticketId')) {
    extra.push(
      'ticket: <the ticket or issue id exactly as the message or the preferences give it, like ABC-123, or none if there is no such id; never make one up>',
    )
  }
  if (extra.length === 0) return NAMING_SYSTEM_PROMPT
  return NAMING_SYSTEM_PROMPT.replace(
    'exactly two lines',
    `exactly ${2 + extra.length} lines`,
  ).replace('\ntitle:', `\n${extra.join('\n')}\ntitle:`)
}

/** The request: the message, and the user's own preferences for names if they set any. */
export function namingPrompt(message: string, preferences?: string): string {
  const parts = [`The message:\n<message>\n${message.trim()}\n</message>`]
  if (preferences?.trim()) {
    parts.push(`The developer's preferences for branch names:\n${preferences.trim()}`)
  }
  return parts.join('\n\n')
}

/** Reads the model's two lines; either may be missing. */
export function parseSuggestion(text: string): {
  branch?: string
  title?: string
  type?: string
  ticket?: string
} {
  const field = (name: string) =>
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.toLowerCase().startsWith(`${name}:`))
      ?.slice(name.length + 1)
      .trim()
  return {
    branch: field('branch'),
    title: field('title'),
    type: field('type'),
    ticket: field('ticket'),
  }
}

const MAX_BRANCH_LENGTH = 50
const MAX_TITLE_LENGTH = 60

/** A suggestion as a safe branch name: lowercase words joined by hyphens, or '' if none. */
export function normaliseBranch(suggestion: string): string {
  const words = suggestion
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[`'"’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  let name = ''
  for (const word of words) {
    const next = name ? `${name}-${word}` : word
    if (next.length > MAX_BRANCH_LENGTH) break
    name = next
  }
  return name || (words[0]?.slice(0, MAX_BRANCH_LENGTH) ?? '')
}

/** A ticket id as a safe part of a branch name, keeping its case; '' for none. */
export function normaliseTicket(suggestion: string): string {
  const ticket = suggestion
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
  return /^(none|n-a|null|unknown)$/i.test(ticket) ? '' : ticket
}

/**
 * Fills a branch name template, such as `{type}/{ticketId}-{description}`. A part that's empty
 * goes, with the separator next to it: no ticket gives `feat/add-cart`, not `feat/-add-cart`.
 */
export function renderBranchTemplate(
  template: string,
  values: Partial<Record<BranchTemplateField, string>>,
): string {
  const filled = template.replace(/\{([^{}]*)\}/g, (_, name: string) => {
    const value = values[name as BranchTemplateField] ?? ''
    return value
  })
  // Split on `/` so a part that's gone doesn't leave an empty folder, then tidy each part's edges.
  return filled
    .split('/')
    .map((part) => part.replace(/([-_.])[-_.]+/g, '$1').replace(/^[-_.]+|[-_.]+$/g, ''))
    .filter(Boolean)
    .join('/')
}

/** A title on one line, without quotes or a trailing full stop. */
export function normaliseTitle(suggestion: string): string {
  const title = suggestion
    .replace(/\s+/g, ' ')
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/\.$/, '')
    .trim()
  return title.length > MAX_TITLE_LENGTH
    ? `${title.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : title
}

/** `name`, or `name-2`, `name-3`… : the first that isn't taken. */
export function freeBranchName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`
}

/**
 * After a session's first message: asks for a branch name and a chat title.
 * Renames the workspace's branch if it still has its placeholder name and renaming is on
 * (a taken name gets a suffix; a name taken in the meantime is retried), and titles the
 * session if it has no title. Never throws: naming is a nicety, so problems are only logged.
 */
export async function nameAfterFirstMessage({
  db,
  session,
  workspace,
  message,
  generate,
  log,
}: {
  db: Database
  session: SessionRow
  workspace: WorkspaceRow
  message: string
  generate: GenerateText
  log?: Logger
}): Promise<void> {
  const renameBranch = db.reads.getSetting(AUTO_RENAME_SETTING) && isPlaceholderBranch(workspace)
  const configured = db.reads.getSetting(BRANCH_TEMPLATE_SETTING).trim()
  // A template that can't be used is ignored, so naming still works.
  const template = configured && !branchTemplateProblem(configured) ? configured : ''
  const fields = template ? branchTemplateParts(template).fields : new Set<BranchTemplateField>()
  if (!renameBranch && session.title) return
  try {
    const preferences = repoPrompt(
      db.reads.getRepo(workspace.repoId)?.prompts,
      'branchRename',
      db.reads.getSetting(BRANCH_RENAME_PROMPT_SETTING),
    )
    const answer = await generate({
      prompt: namingPrompt(message, preferences),
      systemPrompt: namingSystemPrompt(fields),
      cwd: workspace.directoryPath,
    })
    const suggestion = parseSuggestion(answer)
    const title = suggestion.title && normaliseTitle(suggestion.title)
    if (title && !db.reads.getSession(session.id)?.title) {
      await db.write('updateSession', { id: session.id, title })
    }
    const description = suggestion.branch && normaliseBranch(suggestion.branch)
    const base =
      description && template
        ? renderBranchTemplate(template, {
            description,
            type: normaliseBranch(suggestion.type ?? '').split('-')[0],
            ticketId: normaliseTicket(suggestion.ticket ?? ''),
          })
        : description
    if (renameBranch && base) await renameWorkspaceBranch(db, workspace, base, log)
  } catch (error) {
    log?.warn(`couldn't name the work after the first message: ${String(error)}`)
  }
}

/**
 * Renames the placeholder branch to `<prefix><base>` (or a free variant of it), in every
 * checkout of the workspace or in none.
 */
async function renameWorkspaceBranch(
  db: Database,
  workspace: WorkspaceRow,
  base: string,
  log?: Logger,
): Promise<void> {
  // The prefix the placeholder got, kept for the new name.
  const prefix = workspace.branch.slice(0, workspace.branch.length - workspace.name.length)
  const checkouts = checkoutsOf(db, workspace)
  for (let attempt = 0; attempt < 3; attempt++) {
    const taken = new Set<string>()
    for (const checkout of checkouts) {
      // Skip if the branch changed meanwhile (the user, or the agent, renamed or switched it).
      const current = await git(checkout.path, ['branch', '--show-current'])
      if (!current.ok || current.stdout !== workspace.branch) {
        log?.info(`not renaming ${workspace.branch}: the workspace is on ${current.stdout || '?'}`)
        return
      }
      // A rebase or merge refers to the branch by name.
      const operation = await gitOperation(checkout.path)
      if (operation) {
        log?.info(`not renaming ${workspace.branch}: a ${operation} is in progress`)
        return
      }
      for (const branch of await existingBranches(checkout.repo.rootPath)) taken.add(branch)
    }
    taken.delete(workspace.branch)
    const name = freeBranchName(`${prefix}${base}`, taken)
    const first = checkouts[0]
    if (name === workspace.branch || !first) return
    const check = await git(first.repo.rootPath, ['check-ref-format', '--branch', name])
    if (!check.ok) {
      log?.warn(`not renaming ${workspace.branch}: ${name} isn't a valid branch name`)
      return
    }
    const done: Checkout[] = []
    let failure = ''
    for (const checkout of checkouts) {
      const renamed = await git(checkout.path, ['branch', '-m', workspace.branch, name])
      if (!renamed.ok) {
        failure = renamed.stderr
        break
      }
      done.push(checkout)
    }
    if (!failure) {
      for (const { folder } of done) {
        if (!folder) continue
        await db.write('updateCheckout', { workspaceId: workspace.id, folder, branch: name })
      }
      await db.write('updateWorkspace', { id: workspace.id, branch: name })
      log?.info(`renamed branch ${workspace.branch} to ${name}`)
      return
    }
    for (const checkout of done) {
      await git(checkout.path, ['branch', '-m', name, workspace.branch])
    }
    // Most likely taken in the meantime: look again.
    log?.warn(`couldn't rename ${workspace.branch} to ${name}: ${failure}`)
  }
}
