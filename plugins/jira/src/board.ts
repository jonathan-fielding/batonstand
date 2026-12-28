import type {
  BoardCard,
  BoardLane,
  BoardProvider,
  ExtensionContext,
} from '@batonstand/extension-api'
import { askBoardSettings } from './board-settings.ts'
import { columnsOf, moveToColumn } from './columns.ts'
import { boardLabel, type Connection } from './connection.ts'
import { type Field, fieldsOf, fieldValues, keepFields } from './custom-fields.ts'
import { createFilters, filterOptions, isFilter, matching, narrowed } from './filters.ts'
import { type BoardConfiguration, type Issue, MOST_ISSUES } from './jira.ts'
import { GROUPINGS, type Grouping, isGrouping, laneEpic, swimlanes } from './lanes.ts'
import { keepMoves, movesOf } from './moves.ts'
import { createTicket } from './new-ticket.ts'
import { ticketDetails } from './ticket.ts'
import type { Work } from './work.ts'

/**
 * The Jira board shown, as the app draws it, with its swimlanes; above it, which of the boards
 * added to show, how to group its cards, and which to leave out.
 */

/** The choice of board that asks for another. */
const ADD_BOARD = 'add'

/** How often an open board is read again. */
export const REFRESH_MS = 60_000
/** A board read longer ago than this has been closed. */
const OPEN_FOR_MS = 90_000

const NEW_TICKET = { id: 'new-ticket', title: 'New ticket' }

const NOT_SET_UP = 'No Jira board yet. Run “Jira: Connect” from the command palette (⌘K).'

/** What of a board's issues it shows, as JQL. */
const shown = ({ type, subQuery }: BoardConfiguration) =>
  // A Scrum board shows its sprint, not its backlog.
  type === 'scrum' ? 'sprint in openSprints()' : subQuery?.query || undefined

export function createBoard(ctx: ExtensionContext, connection: Connection, work: Work) {
  let listener: (() => void) | undefined
  let lastRead = 0
  /** The user is asked to connect once a run, when the board is first opened. */
  let offered = false
  /** A board that's been said to be too long to show whole. */
  let cut: number | undefined

  const timer = setInterval(() => {
    // Only while it's on screen: each reading it prompts keeps it going.
    if (Date.now() - lastRead < OPEN_FOR_MS) listener?.()
  }, REFRESH_MS)

  async function open() {
    let current = await connection.current()
    if (!current && !offered) {
      offered = true
      await connection.setUp()
      current = await connection.current()
    }
    if (!current) throw new Error(NOT_SET_UP)
    return current
  }

  /** The columns of the board last read, to read its cards against. */
  let read: { id: number; configuration: BoardConfiguration } | undefined
  async function configurationOf({ jira, board }: Awaited<ReturnType<typeof open>>) {
    const configuration = await jira.configuration(board.id)
    read = { id: board.id, configuration }
    return configuration
  }
  const known = async (current: Awaited<ReturnType<typeof open>>) =>
    read?.id === current.board.id ? read.configuration : configurationOf(current)

  /** How a board's cards are grouped, as Jira keeps it for each board. */
  const groupingKey = (boardId: number) => `swimlanes:${boardId}`
  async function groupingOf(boardId: number): Promise<Grouping> {
    const saved = await ctx.storage.kv.get<string>(groupingKey(boardId))
    return isGrouping(saved) ? saved : 'none'
  }

  const filters = createFilters(ctx)

  /** The issues last read, to group or filter again without asking Jira, and their lanes. */
  let last: { boardId: number; issues: Issue[] } | undefined
  let redraw = false
  let lanes: BoardLane[] = []

  const card = (site: string, columnId: string, issue: Issue, custom: Field[]): BoardCard => {
    const { key, fields } = issue
    return {
      id: key,
      columnId,
      title: (fields.summary || key).slice(0, 500),
      subtitle: key,
      badges: [
        ...[fields.issuetype?.name, fields.priority?.name].flatMap((name) =>
          name ? name.slice(0, 50) : [],
        ),
        ...fieldValues(issue, custom).map(({ name, value }) =>
          `${name}: ${value.replace(/\s+/g, ' ')}`.slice(0, 100),
        ),
      ],
      assignee: fields.assignee?.displayName?.slice(0, 200),
      url: `${site}/browse/${key}`,
    }
  }

  const provider: BoardProvider = {
    async getColumns() {
      const columns = columnsOf(await configurationOf(await open()))
      return columns.map(({ statuses: _, ...column }) => column)
    },
    async getCards() {
      const current = await open()
      const configuration = await known(current)
      const columns = columnsOf(configuration)
      const { jira, board } = current
      const chosen = await filters.of(board.id)
      const shownFields = await fieldsOf(ctx, board.id)
      // Only how they're shown changed: the same issues, in other lanes or fewer.
      const reuse = redraw && last?.boardId === board.id ? last.issues : undefined
      redraw = false
      const { issues, more } = reuse
        ? { issues: reuse, more: false }
        : await jira.boardIssues(
            board.id,
            narrowed(shown(configuration), configuration.columnConfig.columns, chosen),
            shownFields.card.map(({ id }) => id),
          )
      last = { boardId: board.id, issues }
      lastRead = Date.now()
      if (more && cut !== board.id) {
        cut = board.id
        await ctx.ui.toast(`Only the first ${MOST_ISSUES} tickets of ${board.name} are shown.`)
      }
      // Those in none of its columns aren't shown, nor make a lane.
      const me = chosen.assignee?.value === 'me' ? await jira.myself() : undefined
      const placed = matching(issues, chosen, me).flatMap((issue) => {
        const status = issue.fields.status?.id ?? ''
        const column = columns.find((one) => one.statuses.includes(status))
        return column ? [{ issue, column }] : []
      })
      const grouping = await groupingOf(board.id)
      const grouped = swimlanes(
        placed.map(({ issue }) => issue),
        grouping,
      )
      lanes =
        grouping === 'epic'
          ? grouped.lanes.map((lane) => ({ ...lane, actions: [NEW_TICKET] }))
          : grouped.lanes
      const cards = placed
        .filter(({ issue }) => !grouped.heads.has(issue.key))
        .map(({ issue, column }) => {
          const laneId = grouped.laneOf.get(issue.key)
          return {
            ...card(jira.site, column.id, issue, shownFields.card),
            ...(laneId ? { laneId } : {}),
          }
        })
      const keys = cards.map(({ id }) => id)
      const linked = await work.workspaces(keys)
      const changes = await work.changes(keys)
      return cards.map((one) => {
        const change = changes.get(one.id)
        return {
          ...one,
          linkedWorkspaceId: linked.get(one.id),
          ...(change && { badges: [...(one.badges ?? []), `◆ ${change}`] }),
        }
      })
    },
    async moveCard(key, columnId) {
      const current = await open()
      const column = columnsOf(await known(current)).find((one) => one.id === columnId)
      if (!column) throw new Error('The board has changed. Refresh it and try again.')
      await moveToColumn(current.jira, key, column)
    },
    getLanes: () => lanes,
    async runLaneAction(_action, laneId) {
      const current = await open()
      const lane = lanes.find((one) => one.id === laneId)
      if (!lane) throw new Error('The board has changed. Refresh it and try again.')
      const epic = laneEpic(laneId)
      // A ticket without an epic goes in the board's project, or that of its tickets.
      const project = (epic ?? current.board.project ?? last?.issues[0]?.key)?.replace(/-\d+$/, '')
      if (!project) throw new Error('This board names no project to put a ticket in.')
      const { type } = await known(current)
      const made = await createTicket(ctx, current.jira, {
        project,
        epic: epic ? { key: epic, title: lane.title } : undefined,
        board: { id: current.board.id, type },
      })
      if (!made) return
      // A Scrum board shows its sprint, not its backlog.
      const unseen =
        type === 'scrum' && !made.sprint ? ' It shows here once it’s in an active sprint.' : ''
      const where = made.sprint ? ` in ${made.sprint}` : ''
      await ctx.ui.toast(`Created ${made.key}${where}.${unseen}`, { tone: 'success' })
    },
    async getOptions() {
      const current = await connection.current()
      if (!current) return []
      const boards = await connection.boards()
      return [
        {
          id: 'board',
          title: 'Board',
          value: String(current.board.id),
          choices: [
            ...boards.map((one) => ({ value: String(one.id), label: boardLabel(one) })),
            { value: ADD_BOARD, label: 'Add a board…' },
          ],
        },
        {
          id: 'swimlanes',
          title: 'Swimlanes',
          value: await groupingOf(current.board.id),
          choices: GROUPINGS.map(({ value, label }) => ({ value, label })),
        },
        ...filterOptions(
          await filters.of(current.board.id),
          last?.boardId === current.board.id ? last.issues : [],
        ),
      ]
    },
    async setOption(option, value) {
      if (option === 'board') {
        if (value === ADD_BOARD) await connection.chooseBoard()
        else await connection.show(Number(value))
        return
      }
      const current = await connection.current()
      if (!current) throw new Error(NOT_SET_UP)
      const { id } = current.board
      if (isFilter(option)) {
        await filters.choose(id, option, value, last?.boardId === id ? last.issues : [])
        redraw = true
        return
      }
      if (option !== 'swimlanes' || !isGrouping(value)) throw new Error('There’s no such choice.')
      await ctx.storage.kv.set(groupingKey(id), value)
      redraw = true
    },
    async openSettings() {
      const current = await open()
      const { id, name } = current.board
      // Asked afresh: the columns may have changed since the board was read.
      const columns = columnsOf(await configurationOf(current))
      const answer = await askBoardSettings(
        ctx,
        name,
        columns,
        {
          moves: await movesOf(ctx, id, columns),
          hide: (await filters.of(id)).hide,
          fields: await fieldsOf(ctx, id),
        },
        current.jira.fields,
      )
      if (!answer) return
      await keepMoves(ctx, id, answer.moves)
      await filters.hide(id, answer.hide)
      await keepFields(ctx, id, answer.fields)
      // Jira leaves out what's old, so a change of that reads the board again.
      redraw = false
    },
    async getCardDetails(key) {
      const { jira, board } = await open()
      const [issue, comments, shownFields] = await Promise.all([
        jira.issue(key),
        jira.comments(key),
        fieldsOf(ctx, board.id),
      ])
      const { facts, body } = ticketDetails(issue, comments, shownFields.ticket)
      return {
        facts: facts.slice(0, 20).map(({ label, value }) => ({
          label: label.slice(0, 100),
          value: value.slice(0, 500),
        })),
        body: body.slice(0, 200_000),
      }
    },
    actions: [{ id: 'assign', title: 'Assign to Claude…' }],
    runAction: async (_action, key) => work.assign(key),
    onDidChange(changed) {
      listener = changed
      return {
        dispose: () => {
          listener = undefined
        },
      }
    },
  }

  return {
    provider,
    refresh() {
      read = undefined
      redraw = false
      listener?.()
    },
    close: () => clearInterval(timer),
  }
}
