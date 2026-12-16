import type { BoardOption, ExtensionContext } from '@batonstand/extension-api'
import type { BoardConfiguration, Issue, Person } from './jira.ts'

/**
 * What narrows a board's cards: whose they are, their type, and how long they've sat in a
 * column such as Done. Each board keeps its own.
 */

export type Filters = {
  /** `me`, `none`, or `id:` and the person's id; everyone's without. */
  assignee?: { value: string; label: string }
  /** The name of the only type shown. */
  type?: string
  /** Hides a column's tickets once they've been in it this many days. */
  hide?: { column: string; days: number }
}

type Columns = BoardConfiguration['columnConfig']['columns']

export const MOST_DAYS = 3650
/** The most choices the app takes in one menu. */
const MOST_CHOICES = 200

export const FILTER_PREFIX = 'filters:'
const keyOf = (boardId: number) => `${FILTER_PREFIX}${boardId}`

const personId = (person: Person) => person.accountId ?? person.name ?? person.displayName ?? ''

/** The column the age rule is about, if there's a rule and the board still has it. */
const ruled = (columns: Columns, filters: Filters) =>
  columns.find((column) => column.name === filters.hide?.column)

/**
 * The board's JQL, narrowed to leave out what's sat too long. Asked of Jira, so that old tickets
 * don't count towards the most that are read.
 */
export function narrowed(jql: string | undefined, columns: Columns, filters: Filters) {
  const statuses = ruled(columns, filters)?.statuses.map((status) => status.id)
  if (!filters.hide || !statuses?.length) return jql
  const since = `"-${filters.hide.days}d"`
  // A ticket made in the column has never changed status, so its age counts too.
  const old = `status in (${statuses.join(', ')}) AND created < ${since} AND NOT status CHANGED AFTER ${since}`
  return jql ? `(${jql}) AND NOT (${old})` : `NOT (${old})`
}

/** The issues whose assignee and type are wanted; `me` is who the token belongs to. */
export function matching(issues: Issue[], { assignee, type }: Filters, me?: Person) {
  const wanted = assignee?.value === 'me' ? me && `id:${personId(me)}` : assignee?.value
  return issues.filter(({ fields }) => {
    if (type && fields.issuetype?.name !== type) return false
    if (!wanted) return true
    if (wanted === 'none') return !fields.assignee
    return !!fields.assignee && `id:${personId(fields.assignee)}` === wanted
  })
}

/** The menus above the board, offering who and what its tickets name. */
export function filterOptions(filters: Filters, issues: Issue[]): BoardOption[] {
  const people = new Map<string, string>()
  const types = new Set<string>()
  for (const { fields } of issues) {
    const name = fields.assignee?.displayName
    if (fields.assignee && name) people.set(`id:${personId(fields.assignee)}`, name.slice(0, 200))
    if (fields.issuetype?.name) types.add(fields.issuetype.name.slice(0, 200))
  }
  const { assignee, type } = filters
  // What's chosen stays listed when no ticket has it any more.
  if (assignee?.value.startsWith('id:')) people.set(assignee.value, assignee.label)
  if (type) types.add(type)
  const byName = (a: string, b: string) => a.localeCompare(b)
  const options: BoardOption[] = [
    {
      id: 'assignee',
      title: 'Assignee',
      value: assignee?.value ?? '',
      choices: [
        { value: '', label: 'Anyone' },
        { value: 'me', label: 'Me' },
        { value: 'none', label: 'Unassigned' },
        ...[...people]
          .sort(([, a], [, b]) => byName(a, b))
          .map(([value, label]) => ({ value, label })),
      ].slice(0, MOST_CHOICES),
    },
    {
      id: 'type',
      title: 'Type',
      value: type ?? '',
      choices: [
        { value: '', label: 'Any type' },
        ...[...types].sort(byName).map((one) => ({ value: one, label: one })),
      ].slice(0, MOST_CHOICES),
    },
  ]
  return options
}

export const isFilter = (option: string) => ['assignee', 'type'].includes(option)

export function createFilters(ctx: ExtensionContext) {
  const of = async (boardId: number): Promise<Filters> =>
    (await ctx.storage.kv.get<Filters>(keyOf(boardId))) ?? {}
  // Nothing undefined is stored.
  const keep = (boardId: number, filters: Filters) =>
    ctx.storage.kv.set(keyOf(boardId), JSON.parse(JSON.stringify(filters)))
  return {
    of,
    /** Keeps a choice made in one of the menus. */
    async choose(boardId: number, option: string, value: string, issues: Issue[]) {
      const filters = await of(boardId)
      const offered = filterOptions(filters, issues).find((one) => one.id === option)
      const choice = offered?.choices.find((one) => one.value === value)
      if (!choice) throw new Error('There’s no such choice.')
      if (option === 'assignee') {
        filters.assignee = value ? { value, label: choice.label } : undefined
      } else {
        filters.type = value || undefined
      }
      await keep(boardId, filters)
    },
    /** Sets, or with none removes, the rule that hides what has sat long in a column. */
    async hide(boardId: number, hide: Filters['hide']) {
      await keep(boardId, { ...(await of(boardId)), hide })
    },
  }
}
