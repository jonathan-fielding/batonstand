import type { BoardOption, ExtensionContext } from '@batonstand/extension-api'
import type { Item } from './github.ts'
import { closedAt } from './issue.ts'

/**
 * What narrows a project's cards: whose they are, what kind they are, and whether closed ones
 * are shown. Each project keeps its own.
 */

export type Filters = {
  /** `me`, `none`, or a login; everyone's without. */
  assignee?: string
  /** `Issue`, `PullRequest` or `DraftIssue`; every kind without. */
  kind?: string
  /** Hides issues and pull requests closed longer ago than this many days; 0 hides them all. */
  closed?: number
}

const KINDS = [
  { value: 'Issue', label: 'Issues' },
  { value: 'PullRequest', label: 'Pull requests' },
  { value: 'DraftIssue', label: 'Drafts' },
]
const AGES = [1, 3, 7, 14, 28]
const DAY = 24 * 60 * 60 * 1000
/** The most choices the app takes in one menu. */
const MOST_CHOICES = 200

export const FILTER_PREFIX = 'filters:'
const keyOf = (projectId: string) => `${FILTER_PREFIX}${projectId}`

function age(days: number): string {
  if (days % 7 === 0) return days === 7 ? '1 week' : `${days / 7} weeks`
  return days === 1 ? '1 day' : `${days} days`
}

/** The items wanted; `me` is who the token belongs to. */
export function matching(
  items: Item[],
  { assignee, kind, closed }: Filters,
  me?: string,
  now = Date.now(),
) {
  const wanted = assignee === 'me' ? me : assignee
  return items.filter((item) => {
    const { content } = item
    if (kind && content?.__typename !== kind) return false
    if (closed !== undefined) {
      const when = closedAt(item)
      if (when !== undefined && now - when > closed * DAY) return false
    }
    if (!wanted) return true
    const people = content?.assignees?.nodes ?? []
    if (wanted === 'none') return people.length === 0
    return people.some((person) => person.login === wanted)
  })
}

/** The menus above the board, offering who its items name. */
export function filterOptions(filters: Filters, items: Item[]): BoardOption[] {
  const people = new Map<string, string>()
  for (const { content } of items) {
    for (const person of content?.assignees?.nodes ?? []) {
      people.set(person.login, (person.name || person.login).slice(0, 200))
    }
  }
  const { assignee, kind, closed } = filters
  // What's chosen stays listed when no item has it any more.
  if (assignee && assignee !== 'me' && assignee !== 'none' && !people.has(assignee)) {
    people.set(assignee, assignee)
  }
  const ages = closed && !AGES.includes(closed) ? [...AGES, closed].sort((a, b) => a - b) : AGES
  return [
    {
      id: 'assignee',
      title: 'Assignee',
      value: assignee ?? '',
      choices: [
        { value: '', label: 'Anyone' },
        { value: 'me', label: 'Me' },
        { value: 'none', label: 'Unassigned' },
        ...[...people]
          .sort(([, a], [, b]) => a.localeCompare(b))
          .map(([value, label]) => ({ value, label })),
      ].slice(0, MOST_CHOICES),
    },
    {
      id: 'kind',
      title: 'Kind',
      value: kind ?? '',
      choices: [{ value: '', label: 'Everything' }, ...KINDS],
    },
    {
      id: 'closed',
      title: 'Hide closed',
      value: closed === undefined ? '' : String(closed),
      choices: [
        { value: '', label: 'Nothing' },
        ...ages.map((one) => ({ value: String(one), label: `After ${age(one)}` })),
        { value: '0', label: 'All of them' },
      ],
    },
  ]
}

export const isFilter = (option: string) => ['assignee', 'kind', 'closed'].includes(option)

export function createFilters(ctx: ExtensionContext) {
  const of = async (projectId: string): Promise<Filters> =>
    (await ctx.storage.kv.get<Filters>(keyOf(projectId))) ?? {}
  return {
    of,
    /** Keeps a choice made in one of the menus. */
    async choose(projectId: string, option: string, value: string, items: Item[]) {
      const filters = await of(projectId)
      const offered = filterOptions(filters, items).find((one) => one.id === option)
      if (!offered?.choices.some((one) => one.value === value)) {
        throw new Error('There’s no such choice.')
      }
      if (option === 'assignee') filters.assignee = value || undefined
      else if (option === 'kind') filters.kind = value || undefined
      else filters.closed = value === '' ? undefined : Number(value)
      // Nothing undefined is stored.
      await ctx.storage.kv.set(keyOf(projectId), JSON.parse(JSON.stringify(filters)))
    },
  }
}
