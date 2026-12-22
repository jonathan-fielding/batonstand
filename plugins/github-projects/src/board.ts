import type {
  BoardCard,
  BoardLane,
  BoardProvider,
  ExtensionContext,
} from '@batonstand/extension-api'
import { type Connection, projectLabel } from './connection.ts'
import { createFilters, filterOptions, isFilter, matching } from './filters.ts'
import { type GitHub, type Item, MOST_ITEMS, type Project } from './github.ts'
import { draftDetails, issueDetails, itemReference, optionOf } from './issue.ts'
import { type Grouping, groupings, swimlanes } from './lanes.ts'
import { createIssue, type Where, whereOf } from './new-issue.ts'
import { columnsField, type Statuses, selectFields } from './statuses.ts'
import { remoteName, type Work } from './work.ts'

/**
 * The GitHub project shown, as the app draws it: a column for each choice of its Status field,
 * with swimlanes; above it, which of the projects added to show, how to group its cards, and
 * which to leave out.
 */

/** The choices of project that ask for another, and for where items move. */
const ADD_PROJECT = 'add'
const STATUSES = 'statuses'
const NEW_ISSUE = 'new'
const COLUMNS = 'columns'

const NEW_ISSUE_BUTTON = { id: 'new-issue', title: 'New issue' }
/** The column of items with no status. */
export const NO_STATUS = 'none'

/** How often an open board is read again. */
export const REFRESH_MS = 60_000
/** A board read longer ago than this has been closed. */
const OPEN_FOR_MS = 90_000

const NOT_SET_UP =
  'No GitHub project yet. Run “GitHub Projects: Connect” from the command palette (⌘K).'

const TYPE_BADGE = { Issue: 'Issue', PullRequest: 'Pull request', DraftIssue: 'Draft' }

export function createBoard(
  ctx: ExtensionContext,
  connection: Connection,
  work: Work,
  statuses: Statuses,
) {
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

  /** The single select field whose choices are the columns. */
  const statusField = async (project: Project) =>
    columnsField(project, await statuses.chosenField(project.id))

  /** How a project's cards are grouped. */
  const groupingKey = (projectId: string) => `swimlanes:${projectId}`
  async function groupingOf(project: Project): Promise<Grouping> {
    const saved = await ctx.storage.kv.get<string>(groupingKey(project.id))
    const offered = groupings(project, (await statusField(project))?.id)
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
      // The number first, so a long repository name is what gets cut off on the card.
      subtitle: (content.repository && content.number !== undefined
        ? `#${content.number} · ${content.repository.nameWithOwner}`
        : 'Draft issue'
      ).slice(0, 200),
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

  /** Walks the user through a new issue, which then shows on the board. */
  async function newIssue(where: Where) {
    const current = await open()
    const project = await known(current)
    const fromItems = (last?.projectId === project.id ? last.items : []).flatMap(
      (item) => item.content?.repository?.nameWithOwner ?? [],
    )
    const fromApp = (await ctx.repositories.list()).flatMap(
      (one) => remoteName(one.remoteUrl) ?? [],
    )
    // The same repository may be named in other capitals.
    const repositories = [
      ...new Map([...fromItems, ...fromApp].map((name) => [name.toLowerCase(), name])).values(),
    ].sort((a, b) => a.localeCompare(b))
    const columns = await statusField(project)
    const made = await createIssue(ctx, current.github, {
      project,
      columns,
      where,
      repositories,
    })
    if (!made) return
    const told = `Created ${made.name} in ${project.title}.`
    if (made.problems.length > 0) {
      await ctx.ui.toast(`${told} ${made.problems.join(' ')}`.slice(0, 400), { tone: 'warning' })
    } else await ctx.ui.toast(told, { tone: 'success' })
    redraw = false
    listener?.()
  }

  const provider: BoardProvider = {
    async getColumns() {
      const project = await projectOf(await open())
      const field = await statusField(project)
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
      const field = await statusField(project)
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
      lanes = grouped.lanes.map((lane) => ({ ...lane, actions: [NEW_ISSUE_BUTTON] }))
      const cards = shown.flatMap((item) => {
        const option = field ? optionOf(item, field.id)?.optionId : undefined
        const made = card(item, option && columns.has(option) ? option : NO_STATUS)
        if (!made) return []
        const laneId = grouped.laneOf.get(item.id)
        return [{ ...made, ...(laneId ? { laneId } : {}) }]
      })
      const ids = cards.map(({ id }) => id)
      const linked = await work.workspaces(ids)
      const changes = await work.changes(ids)
      return cards.map((one) => {
        const change = changes.get(one.id)
        return {
          ...one,
          linkedWorkspaceId: linked.get(one.id),
          ...(change && { badges: [...(one.badges ?? []), `◆ ${change}`] }),
        }
      })
    },
    async moveCard(itemId, columnId) {
      const current = await open()
      const project = await known(current)
      const field = await statusField(project)
      const option = field?.options?.find((one) => one.id === columnId)
      if (!field || (!option && columnId !== NO_STATUS)) {
        throw new Error('The project has changed. Refresh it and try again.')
      }
      await current.github.setOption(project.id, itemId, field.id, option?.id)
    },
    getLanes: () => lanes,
    async runLaneAction(_action, laneId) {
      const lane = lanes.find((one) => one.id === laneId)
      if (!lane) throw new Error('The board has changed. Refresh it and try again.')
      await newIssue(whereOf(laneId, lane.title))
    },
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
            { value: NEW_ISSUE, label: 'New issue…' },
            { value: STATUSES, label: 'Statuses items move to…' },
            // The app shows five menus at most: this one is asked in a dialog instead.
            ...(selectFields(project).length > 1
              ? [{ value: COLUMNS, label: 'Make columns of another field…' }]
              : []),
          ],
        },
        {
          id: 'swimlanes',
          title: 'Swimlanes',
          value: await groupingOf(project),
          choices: groupings(project, (await statusField(project))?.id),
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
        else if (value === NEW_ISSUE) await newIssue({})
        else if (value === STATUSES) {
          const current = await open()
          await statuses.ask(await known(current))
        } else if (value === COLUMNS) {
          const current = await open()
          if (await statuses.askField(await known(current))) redraw = true
        } else await connection.show(value)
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
      const offered = groupings(project, (await statusField(project))?.id)
      if (option !== 'swimlanes' || !offered.some((one) => one.value === value)) {
        throw new Error('There’s no such choice.')
      }
      await ctx.storage.kv.set(groupingKey(id), value)
      redraw = true
    },
    async getCardDetails(itemId) {
      const { github } = await open()
      const { content } = await github.item(itemId)
      if (!content) throw new Error('Your token can’t read this item’s issue.')
      let details: { facts: { label: string; value: string }[]; body: string }
      if (content.__typename === 'DraftIssue') {
        details = draftDetails(await github.draft(content.id ?? ''))
      } else {
        const [owner = '', name = ''] = content.repository?.nameWithOwner.split('/') ?? []
        const issue = await github.issue({ owner, name, number: content.number ?? 0 })
        if (!issue)
          throw new Error(
            `GitHub shows no ${itemReference({ id: itemId, content })} to your token.`,
          )
        details = issueDetails(issue)
      }
      return {
        facts: details.facts.map(({ label, value }) => ({ label, value: value.slice(0, 500) })),
        body: details.body.slice(0, 200_000),
      }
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
    newIssue: () => newIssue({}),
    refresh() {
      read = undefined
      redraw = false
      listener?.()
    },
    close: () => clearInterval(timer),
  }
}
