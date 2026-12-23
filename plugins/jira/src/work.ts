import type { ExtensionContext } from '@batonstand/extension-api'
import { columnsOf, moveToColumn } from './columns.ts'
import type { Connection } from './connection.ts'
import type { Jira } from './jira.ts'
import { columnFor, movesOf, type Step } from './moves.ts'
import { ticketFile } from './ticket.ts'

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
  async function moveTo(jira: Jira, key: string, step: Step, scope: string): Promise<void> {
    if (!on('moveTickets')) return
    const boardId =
      (await ctx.storage.kv.get<number>(`board:${scope}`)) ?? (await connection.current())?.board.id
    if (boardId === undefined) return
    const columns = columnsOf(await jira.configuration(boardId))
    const column = columnFor(columns, await movesOf(ctx, boardId, columns), step)
    if (column) await moveToColumn(jira, key, column)
  }

  /** One change per ticket unless set to share a change by epic; or ask each time. */
  const grouping = () => {
    const value = String(ctx.settings.get('grouping') ?? 'ticket').toLowerCase()
    return value === 'epic' || value === 'ask' ? value : 'ticket'
  }
  /** The tickets a change is for. */
  const ticketsOf = async (changeId: string) =>
    (await ctx.storage.kv.get<string[]>(`tickets:${changeId}`)) ?? []

  /** Does each, and says which couldn't be done. */
  async function attempt(about: string, ...steps: (() => Promise<unknown>)[]): Promise<boolean> {
    const failed: string[] = []
    for (const step of steps) {
      await step().catch((error: Error) => failed.push(error.message))
    }
    if (failed.length > 0) await warn(`${about} ${failed.join(' ')}`)
    return failed.length === 0
  }

  const api = {
    onChange(listener: () => void) {
      changed = listener
    },
    /** A badge for each of these tickets that has a change: its name and how many workspaces. */
    async changes(keys: string[]): Promise<Map<string, string>> {
      const found = new Map<string, string>()
      const stored = new Set(await ctx.storage.kv.keys())
      const ids = new Map<string, string>()
      for (const key of keys) {
        if (!stored.has(`change:${key}`)) continue
        const id = await ctx.storage.kv.get<string>(`change:${key}`)
        if (id) ids.set(key, id)
      }
      if (ids.size === 0) return found
      const known = new Map(
        (await ctx.changes.get([...new Set(ids.values())])).map((c) => [c.id, c]),
      )
      for (const [key, id] of ids) {
        const change = known.get(id)
        if (!change || change.archived) continue
        const n = change.workspaceIds.length
        found.set(key, `${change.title} · ${n} workspace${n === 1 ? '' : 's'}`)
      }
      return found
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

    /** Hands the ticket to Claude, as a change: a new one, or one that exists. */
    async assign(key: string): Promise<void> {
      const jira = await connection.jira()
      if (!jira) throw new Error(NOT_CONNECTED)
      return api.assignToChange(jira, key)
    },

    /**
     * Tickets assigned before changes were kept per workspace (`workspace:<id>`) move to the
     * change that workspace is in, where the rest of this looks for them. Done once: what was
     * moved is deleted.
     */
    async moveOldAssignments(): Promise<void> {
      const old = (await ctx.storage.kv.keys()).filter((name) => name.startsWith('workspace:'))
      if (old.length === 0) return
      const changes = await ctx.changes.list({ includeArchived: true })
      for (const name of old) {
        const workspaceId = name.slice('workspace:'.length)
        const key = await ctx.storage.kv.get<string>(name)
        const change = changes.find((one) => one.workspaceIds.includes(workspaceId))
        if (key && change) {
          if (!(await ctx.storage.kv.get(`change:${key}`))) {
            await ctx.storage.kv.set(`change:${key}`, change.id)
          }
          const keys = await ticketsOf(change.id)
          if (!keys.includes(key)) await ctx.storage.kv.set(`tickets:${change.id}`, [...keys, key])
          const board = await ctx.storage.kv.get<number>(`board:${workspaceId}`)
          if (board !== undefined && !(await ctx.storage.kv.get(`board:change:${change.id}`))) {
            await ctx.storage.kv.set(`board:change:${change.id}`, board)
          }
        }
        await ctx.storage.kv.delete(name)
        await ctx.storage.kv.delete(`board:${workspaceId}`)
      }
    },

    /** The change the ticket is for: its own, or its epic's, as the setting says. */
    async changeFor(_jira: Jira, key: string, epic: string | undefined) {
      const mode = grouping()
      const stored = async (name: string) => {
        const id = await ctx.storage.kv.get<string>(name)
        if (!id) return undefined
        const [found] = await ctx.changes.get([id])
        return found && !found.archived ? found.id : undefined
      }
      if (mode === 'ask') return undefined
      const own = await stored(`change:${key}`)
      if (own || mode !== 'epic' || !epic) return own
      return stored(`epic:${epic}`)
    },

    /** Starts a change from the ticket in the app's dialog, and remembers what it made. */
    async assignToChange(jira: Jira, key: string): Promise<void> {
      const [repositories, issue, comments, last] = await Promise.all([
        ctx.repositories.list(),
        jira.issue(key),
        jira.comments(key),
        ctx.storage.kv.get<string>('repository'),
      ])
      if (repositories.length === 0) {
        throw new Error(
          'Jira has no repository to work in: add one to Batonstand, or turn Jira on in one’s settings.',
        )
      }
      const summary = issue.fields.summary ?? ''
      const parent = issue.fields.parent
      const epic = parent?.fields?.issuetype?.name === 'Epic' ? parent.key : undefined
      const filename = `${key}.md`
      const changeId = await api.changeFor(jira, key, epic)
      const made = await ctx.changes.start({
        title: `${key}: ${summary}`.slice(0, 200),
        goal: summary,
        refs: [
          {
            kind: 'jira',
            key,
            url: `${jira.site}/browse/${key}`,
            ...(summary && { title: summary }),
          },
        ],
        ...(last && repositories.some((r) => r.id === last) && { repositoryIds: [last] }),
        ...(changeId && { changeId }),
        firstMessage: {
          message: `Read ${ctx.workspaceContext.directory}/${filename}, the Jira ticket ${key}, and implement it.`,
        },
        files: [{ path: filename, contents: ticketFile(jira.site, issue, comments) }],
      })
      if (!made) return
      const [first] = made.workspaces
      if (!first) throw new Error(made.failed[0]?.message ?? 'No workspace could be started.')
      const id = made.change.id
      await ctx.storage.kv.set(`ticket:${key}`, first.id)
      await ctx.storage.kv.set(`change:${key}`, id)
      if (epic && grouping() === 'epic') await ctx.storage.kv.set(`epic:${epic}`, id)
      const keys = await ticketsOf(id)
      if (!keys.includes(key)) await ctx.storage.kv.set(`tickets:${id}`, [...keys, key])
      await ctx.storage.kv.delete(`stage:${id}`)
      const board = (await connection.current())?.board.id
      if (board !== undefined) await ctx.storage.kv.set(`board:change:${id}`, board)
      const repository = made.workspaces.at(-1)?.repositoryId
      if (repository) await ctx.storage.kv.set('repository', repository)
      changed()
      await attempt(
        `Started ${key}, but not all of it reached Jira.`,
        () => moveTo(jira, key, 'start', `change:${id}`),
        async () => {
          if (!on('comment')) return
          const names = made.workspaces.map((w) => w.name).join(', ')
          await jira.comment(
            key,
            `Work started in Batonstand, in the change ${made.change.title}: ${names}.`,
          )
        },
      )
      if (made.failed.length > 0) {
        await warn(`${key}: ${made.failed.map((f) => f.message).join(' ')}`)
      }
      changed()
    },

    /** Moves the tickets of a change as the change reaches each stage. */
    async changePullRequests(event: { changeId: string; state: 'open' | 'passing' | 'merged' }) {
      if (event.state === 'passing') return
      const keys = await ticketsOf(event.changeId)
      if (keys.length === 0) return
      const jira = await connection.jira()
      if (!jira) return
      await ctx.storage.kv.set(`stage:${event.changeId}`, event.state)
      for (const key of keys) {
        // Each is passed on once per stage, however often it's heard.
        const done = `told:${event.state}:${event.changeId}:${key}`
        if (await ctx.storage.kv.get(done)) continue
        const told = await attempt(
          `${key}’s change has ${event.state === 'open' ? 'open pull requests' : 'merged pull requests'}, but not all of it reached Jira.`,
          () =>
            moveTo(
              jira,
              key,
              event.state === 'open' ? 'opened' : 'merged',
              `change:${event.changeId}`,
            ),
        )
        if (told) await ctx.storage.kv.set(done, true)
      }
      changed()
    },

    /** A workspace joining a change that was in review or done puts its tickets back to work. */
    async workspaceAdded(event: { changeId: string }) {
      const stage = await ctx.storage.kv.get<string>(`stage:${event.changeId}`)
      if (stage !== 'open' && stage !== 'merged') return
      const keys = await ticketsOf(event.changeId)
      const jira = keys.length > 0 ? await connection.jira() : undefined
      if (!jira) return
      await ctx.storage.kv.delete(`stage:${event.changeId}`)
      for (const key of keys) {
        await ctx.storage.kv.delete(`told:open:${event.changeId}:${key}`)
        await ctx.storage.kv.delete(`told:merged:${event.changeId}:${key}`)
        await attempt(`${key} has more work, but not all of it reached Jira.`, () =>
          moveTo(jira, key, 'start', `change:${event.changeId}`),
        )
      }
      changed()
    },
  }
  return api
}

export type Work = ReturnType<typeof createWork>
