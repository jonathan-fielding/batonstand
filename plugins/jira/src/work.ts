import type { ExtensionContext, PullRequestEvent } from '@batonstand/extension-api'
import { columnsOf, moveToColumn } from './columns.ts'
import type { Connection } from './connection.ts'
import type { Jira } from './jira.ts'
import { columnFor, movesOf, type Step } from './moves.ts'
import { slug, ticketFile } from './ticket.ts'

/** Tickets handed to Claude, and moved along as the work goes. */

export const NOT_CONNECTED =
  'Jira isn’t connected. Run “Jira: Connect” from the command palette (⌘K).'

export function createWork(ctx: ExtensionContext, connection: Connection) {
  let changed = () => {}
  const warn = (text: string) => ctx.ui.toast(text.slice(0, 400), { tone: 'warning' })
  const on = (setting: string) => ctx.settings.get(setting) === true

  /**
   * Moves a ticket to the column its board names for this step, if tickets are to be moved. The
   * board is the one it was assigned from, or else the one that's open.
   */
  async function moveTo(jira: Jira, key: string, step: Step, workspaceId: string): Promise<void> {
    if (!on('moveTickets')) return
    const boardId =
      (await ctx.storage.kv.get<number>(`board:${workspaceId}`)) ??
      (await connection.current())?.board.id
    if (boardId === undefined) return
    const columns = columnsOf(await jira.configuration(boardId))
    const column = columnFor(columns, await movesOf(ctx, boardId, columns), step)
    if (column) await moveToColumn(jira, key, column)
  }

  /** Does each, and says which couldn't be done. */
  async function attempt(about: string, ...steps: (() => Promise<unknown>)[]): Promise<boolean> {
    const failed: string[] = []
    for (const step of steps) {
      await step().catch((error: Error) => failed.push(error.message))
    }
    if (failed.length > 0) await warn(`${about} ${failed.join(' ')}`)
    return failed.length === 0
  }

  return {
    onChange(listener: () => void) {
      changed = listener
    },
    /** The workspace last started for each of these tickets. */
    async workspaces(keys: string[]): Promise<Map<string, string>> {
      const linked = new Set(await ctx.storage.kv.keys())
      const found = new Map<string, string>()
      for (const key of keys) {
        if (!linked.has(`ticket:${key}`)) continue
        const id = await ctx.storage.kv.get<string>(`ticket:${key}`)
        if (id) found.set(key, id)
      }
      return found
    },

    /** Asks how, then starts a workspace whose agent works on the ticket. */
    async assign(key: string): Promise<void> {
      const jira = await connection.jira()
      if (!jira) throw new Error(NOT_CONNECTED)
      const [repositories, issue, comments, started, last] = await Promise.all([
        ctx.repositories.list(),
        jira.issue(key),
        jira.comments(key),
        ctx.storage.kv.get<string>(`ticket:${key}`),
        ctx.storage.kv.get<string>('repository'),
      ])
      if (repositories.length === 0) {
        throw new Error(
          'Jira has no repository to work in: add one to Batonstand, or turn Jira on in one’s settings.',
        )
      }
      const filename = `${key}.md`
      const summary = issue.fields.summary ?? ''
      const answer = await ctx.ui.showDialog({
        title: `Assign ${key} to Claude`,
        message: [
          summary,
          'Claude gets the ticket as a file, in a new workspace.',
          started ? 'A workspace was already started for this ticket; this makes another.' : '',
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 2000),
        confirmLabel: 'Start',
        fields: [
          {
            id: 'repository',
            label: 'Repository',
            type: 'select',
            value: last,
            options: repositories.slice(0, 200).map(({ id, name }) => ({ value: id, label: name })),
          },
          { id: 'base', label: 'Base branch (empty for the repository’s default)' },
          {
            id: 'message',
            label: 'First message',
            type: 'multiline',
            value: `Read ${ctx.workspaceContext.directory}/${filename}, the Jira ticket ${key}, and implement it.`,
            required: true,
          },
        ],
      })
      if (!answer) return
      const repository = repositories.find((one) => one.id === answer.repository)
      if (!repository) throw new Error('That repository is gone.')
      const end = slug(summary)
      const { workspace } = await ctx.workspaces.create({
        repositoryId: repository.id,
        name: key,
        // A project has no branches.
        ...(repository.kind === 'repository'
          ? {
              branch: `jira/${key}${end ? `-${end}` : ''}`,
              baseBranch: answer.base?.trim() || undefined,
            }
          : {}),
        firstSession: { message: answer.message ?? '', title: key },
        files: [{ path: filename, contents: ticketFile(jira.site, issue, comments) }],
      })
      await ctx.storage.kv.set(`ticket:${key}`, workspace.id)
      await ctx.storage.kv.set(`workspace:${workspace.id}`, key)
      // Its moves are those of the board it was assigned from.
      const board = (await connection.current())?.board.id
      if (board !== undefined) await ctx.storage.kv.set(`board:${workspace.id}`, board)
      await ctx.storage.kv.set('repository', repository.id)
      changed()
      const where = workspace.branch ? ` on the branch ${workspace.branch}` : ''
      await attempt(
        `Started ${key}, but not all of it reached Jira.`,
        () => moveTo(jira, key, 'start', workspace.id),
        async () => {
          if (!on('comment')) return
          const text = `Work started in Batonstand, in the workspace ${workspace.name}${where}.`
          await jira.comment(key, text)
        },
      )
      changed()
    },

    /** Passes on to the ticket that its workspace's pull request was opened or merged. */
    async pullRequest(what: 'opened' | 'merged', event: PullRequestEvent): Promise<void> {
      const key = await ctx.storage.kv.get<string>(`workspace:${event.workspaceId}`)
      if (!key) return
      // Each is passed on once, however often it's heard.
      const done = `told:${what}:${event.url}`
      if (await ctx.storage.kv.get(done)) return
      const jira = await connection.jira()
      if (!jira) return
      const told = await attempt(
        `${key}’s pull request was ${what}, but not all of it reached Jira.`,
        () => moveTo(jira, key, what === 'opened' ? 'opened' : 'merged', event.workspaceId),
        async () => {
          if (what !== 'opened' || !on('comment')) return
          await jira.comment(key, 'Pull request opened: ', event.url)
        },
      )
      if (told) await ctx.storage.kv.set(done, true)
      changed()
    },
  }
}

export type Work = ReturnType<typeof createWork>
