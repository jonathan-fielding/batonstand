import { isAbsolute, relative } from 'node:path'
import type { ServerTool } from '@batonstand/agent-claude'
import {
  ProtocolError,
  type SessionToolInput,
  type SessionToolName,
  sessionToolInputs,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { AttentionEvent } from '../attention.ts'
import type { Database } from '../db/index.ts'
import type { DiffService } from '../diff/service.ts'
import { git } from '../git/git.ts'
import { findRemote } from '../git/repository.ts'
import { reviewDocument } from '../reviews/attachment.ts'
import type { ReviewService } from '../reviews/service.ts'
import type { SidebarUpdates } from '../sidebar-updates.ts'
import type { TerminalSource } from '../terminals/service.ts'
import { checkoutsOf, inWorkspace, requireCheckout } from '../workspaces/checkouts.ts'

/**
 * What the tools every chat gets do: read the workspace's diff, its review
 * comments and terminals, comment on its lines, change its target branch and call the user.
 * Each answers with text for the agent; a mistake it can fix is a ProtocolError.
 */

/** Longer diffs are cut, with a note on asking for less. */
export const MAX_DIFF_CHARS = 200_000

export interface SessionToolContext {
  db: Database
  diffs: DiffService
  reviews: ReviewService
  terminals?: {
    output(
      workspaceId: string,
      options: { source?: TerminalSource; maxLines?: number },
    ): { terminal: string; text: string } | undefined
  }
  spotlight?: { output(workspaceId: string, maxLines?: number): string }
  notify?: (event: AttentionEvent) => void
  sidebarUpdates?: SidebarUpdates
}

/** Which chat and workspace a call comes from. */
export interface ToolCaller {
  sessionId: string
  workspaceId: string
}

export type SessionToolHandlers = {
  [N in SessionToolName]: (input: SessionToolInput<N>, caller: ToolCaller) => Promise<string>
}

const refuse = (message: string) => new ProtocolError('invalid_input', message)

export function createSessionTools({
  db,
  diffs,
  reviews,
  terminals,
  spotlight,
  notify,
  sidebarUpdates,
}: SessionToolContext): SessionToolHandlers {
  function workspaceOf(workspaceId: string) {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace || workspace.state === 'archived') {
      throw new ProtocolError('not_found', 'The workspace is gone or archived.')
    }
    return workspace
  }

  /** A path the agent gave, relative to the workspace; refused if it's outside. */
  function relativePath(root: string, file: string): string {
    const path = isAbsolute(file) ? relative(root, file) : file.replace(/^\.\//, '')
    if (path === '' || path.startsWith('..') || isAbsolute(path)) {
      throw refuse(`${file} isn’t in the workspace.`)
    }
    return path
  }

  /** The workspace's changes against its target branch: what the diff panel shows. */
  async function compared(workspaceId: string) {
    const workspace = workspaceOf(workspaceId)
    const list = await diffs.list(workspaceId, 'all')
    return { workspace, list }
  }

  return {
    async NotifyUser({ message }, { sessionId }) {
      notify?.({ sessionId, kind: 'message', message })
      return 'The user has been notified.'
    },

    async GetWorkspaceDiff({ file, stat }, { workspaceId }) {
      const { workspace, list } = await compared(workspaceId)
      const checkouts = checkoutsOf(db, workspace)
      if (list.files.length === 0) {
        const targets = [...new Set(checkouts.map((c) => c.targetBranch))].join(', ')
        return `No changes compared with ${targets}.`
      }
      const path = file && relativePath(workspace.directoryPath, file)
      const only = path ? requireCheckout(checkouts, path) : undefined
      const bases = list.base.split(',')
      const trees = list.tree.split(',')
      const parts: string[] = []
      for (const [index, checkout] of checkouts.entries()) {
        if (only && only.index !== index) continue
        const prefix = inWorkspace(checkout, '')
        const args = ['diff', '--no-color', '--find-renames']
        // Paths as the workspace has them, so they can be given back.
        if (prefix) args.push(`--src-prefix=a/${prefix}`, `--dst-prefix=b/${prefix}`)
        if (stat) args.push('--stat=200')
        args.push(bases[index] as string, trees[index] as string)
        if (only) args.push('--', only.path)
        const result = await git(checkout.path, args)
        if (!result.ok) throw new ProtocolError('internal', `git diff failed: ${result.stderr}`)
        const found = result.stdout.trimEnd()
        if (!found) continue
        // A stat has no prefixes, so it's headed with the folder.
        parts.push(stat && prefix ? `In ${checkout.folder}/:\n${found}` : found)
      }
      const text = parts.join('\n')
      if (!text) return file ? `${file} hasn’t changed.` : 'No changes.'
      if (text.length <= MAX_DIFF_CHARS) return text
      return `${text.slice(0, MAX_DIFF_CHARS)}\n\n[The diff was cut at ${MAX_DIFF_CHARS} characters. Ask with stat: true for the list of files, then with file for each.]`
    },

    async GetDiffComments({ file }, { workspaceId }) {
      const { workspace, list } = await compared(workspaceId)
      const only = file ? relativePath(workspace.directoryPath, file) : undefined
      const threads = (await reviews.list(workspaceId, list)).filter(
        (thread) => !thread.resolved && (!only || thread.path === only),
      )
      if (threads.length === 0) {
        return only ? `No open review comments on ${only}.` : 'No open review comments.'
      }
      return reviewDocument(
        threads.map((thread) => {
          const place = thread.location ?? thread
          return {
            path: thread.path,
            side: thread.side,
            startLine: place.startLine,
            endLine: place.endLine,
            outdated: thread.location === null,
            code: thread.code,
            comments: thread.comments.map(({ body, author }) => ({ body, author })),
          }
        }),
      )
    },

    async DiffComment({ comments }, { workspaceId }) {
      const { workspace, list } = await compared(workspaceId)
      const results: string[] = []
      let posted = 0
      for (const comment of comments) {
        const path = relativePath(workspace.directoryPath, comment.file)
        try {
          await reviews.add({
            workspaceId,
            base: list.base,
            tree: list.tree,
            path,
            side: 'new',
            startLine: comment.lineNumber,
            endLine: comment.lineNumber,
            body: comment.body,
            author: 'agent',
          })
          posted++
        } catch (error) {
          results.push(`${path}:${comment.lineNumber}: ${(error as Error).message}`)
        }
      }
      sidebarUpdates?.notify()
      const summary = `Posted ${posted} of ${comments.length} ${comments.length === 1 ? 'comment' : 'comments'}.`
      return results.length ? `${summary}\n${results.join('\n')}` : summary
    },

    async GetTerminalOutput({ source, maxLines }, { workspaceId }) {
      workspaceOf(workspaceId)
      if (source === 'spotlight') {
        return spotlight?.output(workspaceId, maxLines) ?? 'Spotlight testing is off.'
      }
      const output = terminals?.output(workspaceId, { source, maxLines })
      if (!output) return 'The workspace has no terminals.'
      return output.text
        ? `Output of ${output.terminal}:\n\n${output.text}`
        : `${output.terminal} has no output.`
    },

    async SetTargetBranch({ targetBranch, repository }, { workspaceId }) {
      const workspace = workspaceOf(workspaceId)
      const branch = targetBranch.replace(/^refs\/heads\//, '')
      const checkouts = checkoutsOf(db, workspace)
      const checkout =
        checkouts.length === 1 && !repository
          ? checkouts[0]
          : checkouts.find((c) => c.folder === repository?.replace(/\/$/, ''))
      if (!checkout) {
        const folders = checkouts.map((c) => c.folder).filter(Boolean)
        throw refuse(
          folders.length
            ? `Say which repository with “repository”: ${folders.join(', ')}.`
            : 'This workspace has one repository: leave “repository” out.',
        )
      }
      const remote = await findRemote(checkout.path)
      const refs = [
        ...(remote ? [`refs/remotes/${remote.remote}/${branch}`] : []),
        `refs/heads/${branch}`,
      ]
      let found = false
      for (const ref of refs) {
        if ((await git(checkout.path, ['rev-parse', '--verify', '--quiet', ref])).ok) {
          found = true
          break
        }
      }
      if (!found) {
        throw refuse(
          `There’s no branch ${branch}${remote ? ` here or on ${remote.remote}` : ''}. Give its name without the remote, such as main.`,
        )
      }
      if (checkout.folder) {
        await db.write('updateCheckout', {
          workspaceId,
          folder: checkout.folder,
          targetBranch: branch,
        })
      }
      // The workspace itself says the first one's.
      if (checkout.folder === checkouts[0]?.folder) {
        await db.write('updateWorkspace', { id: workspaceId, targetBranch: branch })
      }
      sidebarUpdates?.notify()
      return `The workspace now targets ${branch}.`
    },
  }
}

/** What each tool is for, as the agent reads it. */
const DESCRIPTIONS: Record<SessionToolName, string> = {
  NotifyUser:
    'Send the user a notification when something needs them: a decision, a review, or work that is done after a long task. One short sentence. Use it sparingly.',
  GetWorkspaceDiff:
    'Get this workspace’s changes compared with its target branch, including uncommitted ones: the same diff the user reviews. Use stat for an overview first on large changes, and file for one file.',
  GetDiffComments:
    'Get the open review comments the user left on this workspace’s diff, with the lines each is about.',
  DiffComment:
    'Leave review comments on lines of this workspace’s changed files, shown to the user in the diff. lineNumber is the line in the file as it is now.',
  GetTerminalOutput:
    'Read what a terminal of this workspace shows: the run script’s output, or a terminal the user works in. With source spotlight, what Spotlight testing has done.',
  SetTargetBranch:
    'Change the branch this workspace’s changes are compared with and its pull request targets, for example after the base branch changed.',
}

const READ_ONLY: ReadonlySet<SessionToolName> = new Set([
  'GetWorkspaceDiff',
  'GetDiffComments',
  'GetTerminalOutput',
])

/** The tools for one chat, as `ServerTool`s for agent-claude's `toolServer`. */
export function sessionServerTools(
  handlers: SessionToolHandlers,
  caller: ToolCaller,
  { diffComments = true }: { diffComments?: boolean } = {},
): ServerTool[] {
  const names = (Object.keys(sessionToolInputs) as SessionToolName[]).filter(
    (name) => diffComments || name !== 'GetDiffComments',
  )
  return names.map((name) => {
    const shape = sessionToolInputs[name]
    const schema = z.object(shape)
    return {
      name,
      description: DESCRIPTIONS[name],
      input: shape,
      readOnly: READ_ONLY.has(name),
      run: async (input) => {
        const parsed = schema.safeParse(input)
        if (!parsed.success) throw refuse(z.prettifyError(parsed.error))
        const handler = handlers[name] as (input: unknown, caller: ToolCaller) => Promise<string>
        return handler(parsed.data, caller)
      },
    }
  })
}
