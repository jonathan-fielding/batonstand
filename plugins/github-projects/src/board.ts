import type {
  BoardCard,
  BoardLane,
  BoardProvider,
  ExtensionContext,
} from '@batonstand/extension-api'
import { type Connection, projectLabel } from './connection.ts'
import { createFilters, filterOptions, isFilter, matching } from './filters.ts'
import { type Field, type GitHub, type Item, MOST_ITEMS, type Project } from './github.ts'
import { itemReference, optionOf } from './issue.ts'
import { type Grouping, groupings, swimlanes } from './lanes.ts'
import type { Work } from './work.ts'

/**
 * The GitHub project shown, as the app draws it: a column for each choice of its Status field,
 * with swimlanes; above it, which of the projects added to show, how to group its cards, and
 * which to leave out.
 */

/** The choice of project that asks for another. */
const ADD_PROJECT = 'add'
/** The column of items with no status. */
export const NO_STATUS = 'none'

/** How often an open board is read again. */
export const REFRESH_MS = 60_000
/** A board read longer ago than this has been closed. */
const OPEN_FOR_MS = 90_000

const NOT_SET_UP =
  'No GitHub project yet. Run “GitHub Projects: Connect” from the command palette (⌘K).'

/** The single select field whose choices are the columns: the one the settings name, or the first. */
export function columnsField(project: Project, name: unknown): Field | undefined {
  const selects = project.fields.filter((field) => field.options)
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase()
  return selects.find((field) => field.name.toLowerCase() === wanted) ?? selects[0]
}

const TYPE_BADGE = { Issue: 'Issue', PullRequest: 'Pull request', DraftIssue: 'Draft' }

export function createBoard(ctx: ExtensionContext, connection: Connection, work: Work) {
  let listener: (() => void) | undefined
  let lastRead = 0
  /** The user is asked to connect once a run, when the board is first opened. */
  let offered = false
  /** A project that's been said to be too long to show whole. */
  let cut: string | undefined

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
  type Current = Awaited<ReturnType<typeof open>>

  /** The fields of the project last read, to read its items against. */
  let read: { id: string; project: Project } | undefined
  async function projectOf({ github, project }: Current) {
    const found = await github.project(project.id)
    read = { id: project.id, project: found }
    return found
  }
  const known = async (current: Current) =>
    read?.id === current.project.id ? read.project : projectOf(current)

  const statusField = (project: Project) => columnsField(project, ctx.settings.get('statusField'))

  /** How a project's cards are grouped. */
  const groupingKey = (projectId: string) => `swimlanes:${projectId}`
  async function groupingOf(project: Project): Promise<Grouping> {
    const saved = await ctx.storage.kv.get<string>(groupingKey(project.id))
    const offered = groupings(project, statusField(project)?.id)
    return offered.some((one) => one.value === saved) ? (saved as string) : 'none'
  }

  const filters = createFilters(ctx)

  /** The items last read, to group or filter again without asking GitHub, and their lanes. */
  let last: { projectId: string; items: Item[] } | undefined
  let redraw = false
  let lanes: BoardLane[] = []

  function card(item: Item, columnId: string): BoardCard | undefined {
    const { content } = item
    // One whose issue the token can't read.
    if (!content) return undefined
    const reference = itemReference(item)
    const state =
      content.__typename === 'DraftIssue'
        ? undefined
        : content.merged
          ? 'Merged'
          : content.state === 'CLOSED'
            ? 'Closed'
            : content.isDraft
              ? 'Draft'
              : undefined
    const assignees = content.assignees?.nodes ?? []
    return {
      id: item.id,
      columnId,
      title: (content.title || reference || 'Untitled').slice(0, 500),
      subtitle: (reference ?? 'Draft issue').slice(0, 200),
      badges: [
        TYPE_BADGE[content.__typename],
        state,
        ...(content.labels?.nodes.map((label) => label.name) ?? []).slice(0, 3),
      ].flatMap((badge) => (badge ? badge.slice(0, 50) : [])),
      assignee:
        assignees
          .map((person) => person.name || person.login)
          .join(', ')
          .slice(0, 200) || undefined,
      ...(content.url ? { url: content.url } : {}),
    }
  }

  async function me(github: GitHub, wanted: boolean) {
    if (!wanted) return undefined
    return (await connection.login()) ?? (await github.myself()).login
  }

  const provider: BoardProvider = {
    async getColumns() {
      const project = await projectOf(await open())
      const field = statusField(project)
      if (!field)
        throw new Error(
          `${project.title} has no single select field, such as Status, to make columns of.`,
        )
      return [
        { id: NO_STATUS, title: `No ${field.name}`.slice(0, 200) },
        ...(field.options ?? []).map((option) => ({
          id: option.id,
          title: option.name.slice(0, 200),
        })),
      ]
    },
    async getCards() {
      const current = await open()
      const project = await known(current)
      const field = statusField(project)
      const columns = new Set(field?.options?.map((option) => option.id))
      const chosen = await filters.of(project.id)
      // Only how they're shown changed: the same items, in other lanes or fewer.
      const reuse = redraw && last?.projectId === project.id ? last.items : undefined
      redraw = false
      const { items, more } = reuse
        ? { items: reuse, more: false }
        : await current.github.items(project.id)
      last = { projectId: project.id, items }
      lastRead = Date.now()
      if (more && cut !== project.id) {
        cut = project.id
        await ctx.ui.toast(`Only the first ${MOST_ITEMS} items of ${project.title} are shown.`)
      }
      const shown = matching(items, chosen, await me(current.github, chosen.assignee === 'me'))
      const grouping = await groupingOf(project)
      const grouped = swimlanes(project, shown, grouping)
      lanes = grouped.lanes
      const cards = shown.flatMap((item) => {
        const option = field ? optionOf(item, field.id)?.optionId : undefined
        const made = card(item, option && columns.has(option) ? option : NO_STATUS)
        if (!made) return []
        const laneId = grouped.laneOf.get(item.id)
        return [{ ...made, ...(laneId ? { laneId } : {}) }]
      })
      const linked = await work.workspaces(cards.map(({ id }) => id))
      return cards.map((one) => ({ ...one, linkedWorkspaceId: linked.get(one.id) }))
    },
    async moveCard(itemId, columnId) {
      const current = await open()
      const project = await known(current)
      const field = statusField(project)
      const option = field?.options?.find((one) => one.id === columnId)
      if (!field || (!option && columnId !== NO_STATUS)) {
        throw new Error('The project has changed. Refresh it and try again.')
      }
      await current.github.setOption(project.id, itemId, field.id, option?.id)
    },
    getLanes: () => lanes,
    async getOptions() {
      const current = await connection.current()
      if (!current) return []
      const project = await known(current)
      const projects = await connection.projects()
      return [
        {
          id: 'project',
          title: 'Project',
          value: current.project.id,
          choices: [
            ...projects.map((one) => ({ value: one.id, label: projectLabel(one) })),
            { value: ADD_PROJECT, label: 'Add a project…' },
          ],
        },
        {
          id: 'swimlanes',
          title: 'Swimlanes',
          value: await groupingOf(project),
          choices: groupings(project, statusField(project)?.id),
        },
        ...filterOptions(
          await filters.of(project.id),
          last?.projectId === project.id ? last.items : [],
        ),
      ]
    },
    async setOption(option, value) {
      if (option === 'project') {
        if (value === ADD_PROJECT) await connection.chooseProject()
        else await connection.show(value)
        return
      }
      const current = await connection.current()
      if (!current) throw new Error(NOT_SET_UP)
      const { id } = current.project
      if (isFilter(option)) {
        await filters.choose(id, option, value, last?.projectId === id ? last.items : [])
        redraw = true
        return
      }
      const project = await known(current)
      const offered = groupings(project, statusField(project)?.id)
      if (option !== 'swimlanes' || !offered.some((one) => one.value === value)) {
        throw new Error('There’s no such choice.')
      }
      await ctx.storage.kv.set(groupingKey(id), value)
      redraw = true
    },
    actions: [{ id: 'assign', title: 'Assign to Claude…' }],
    async runAction(_action, itemId) {
      const current = await open()
      await work.assign(current.project, await known(current), itemId)
    },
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
