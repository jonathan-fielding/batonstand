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

const AGES = [1, 3, 7, 14, 28]
const MOST_DAYS = 3650
/** The most choices the app takes in one menu. */
const MOST_CHOICES = 200
const OTHER = 'other'

export const FILTER_PREFIX = 'filters:'
const keyOf = (boardId: number) => `${FILTER_PREFIX}${boardId}`

const personId = (person: Person) => person.accountId ?? person.name ?? person.displayName ?? ''

function age(days: number): string {
  if (days % 7 === 0) return days === 7 ? '1 week' : `${days / 7} weeks`
  return days === 1 ? '1 day' : `${days} days`
}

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
export function filterOptions(filters: Filters, issues: Issue[], columns: Columns): BoardOption[] {
  const people = new Map<string, string>()
  const types = new Set<string>()
  for (const { fields } of issues) {
    const name = fields.assignee?.displayName
    if (fields.assignee && name) people.set(`id:${personId(fields.assignee)}`, name.slice(0, 200))
    if (fields.issuetype?.name) types.add(fields.issuetype.name.slice(0, 200))
  }
  const { assignee, type, hide } = filters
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
  const column = ruled(columns, filters) ?? columns.at(-1)
  if (!column) return options
  const days = ruled(columns, filters) ? hide?.days : undefined
  const ages = days && !AGES.includes(days) ? [...AGES, days].sort((a, b) => a - b) : AGES
  options.push({
    id: 'hide',
    title: `Hide from ${column.name}`.slice(0, 60),
    value: days ? String(days) : '',
    choices: [
      { value: '', label: 'Nothing' },
      ...ages.map((one) => ({ value: String(one), label: `After ${age(one)}` })),
      { value: OTHER, label: 'Another column or time…' },
    ],
  })
  return options
}

/** Asks which column, and after how long; undefined if the user gives up. */
async function askRule(ctx: ExtensionContext, columns: Columns, filters: Filters) {
  let column = (ruled(columns, filters) ?? columns.at(-1))?.name ?? ''
  let days = String(filters.hide?.days ?? 7)
  let problem: string | undefined
  for (;;) {
    const answer = await ctx.ui.showDialog({
      title: 'Hide old tickets',
      message: problem ?? 'Tickets that have been in the column longer than this aren’t shown.',
      confirmLabel: 'Hide',
      fields: [
        {
          id: 'column',
          label: 'Column',
          type: 'select',
          value: column,
          options: columns.map(({ name }) => ({ value: name, label: name.slice(0, 200) })),
        },
        { id: 'days', label: 'Days in the column', value: days, required: true },
      ],
    })
    if (!answer) return undefined
    column = answer.column ?? column
    days = (answer.days ?? '').trim()
    const number = Number(days)
    if (/^\d+$/.test(days) && number >= 1 && number <= MOST_DAYS) return { column, days: number }
    problem = `Enter a number of days, from 1 to ${MOST_DAYS}.`
  }
}

export const isFilter = (option: string) => ['assignee', 'type', 'hide'].includes(option)

export function createFilters(ctx: ExtensionContext) {
  const of = async (boardId: number): Promise<Filters> =>
    (await ctx.storage.kv.get<Filters>(keyOf(boardId))) ?? {}
  return {
    of,
    /** Keeps a choice made in one of the menus. */
    async choose(
      boardId: number,
      option: string,
      value: string,
      issues: Issue[],
      columns: Columns,
    ) {
      const filters = await of(boardId)
      const offered = filterOptions(filters, issues, columns).find((one) => one.id === option)
      const choice = offered?.choices.find((one) => one.value === value)
      if (!choice) throw new Error('There’s no such choice.')
      if (option === 'assignee') {
        filters.assignee = value ? { value, label: choice.label } : undefined
      } else if (option === 'type') {
        filters.type = value || undefined
      } else if (value === OTHER) {
        const rule = await askRule(ctx, columns, filters)
        if (!rule) return
        filters.hide = rule
      } else {
        const column = (ruled(columns, filters) ?? columns.at(-1))?.name ?? ''
        filters.hide = value ? { column, days: Number(value) } : undefined
      }
      // Nothing undefined is stored.
      await ctx.storage.kv.set(keyOf(boardId), JSON.parse(JSON.stringify(filters)))
    },
  }
}
