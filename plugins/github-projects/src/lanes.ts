import type { BoardLane } from '@batonstand/extension-api'
import type { Field, Item, Project } from './github.ts'
import { iterationOf, optionOf } from './issue.ts'

/**
 * A project's swimlanes, as GitHub groups a board: by assignee, repository, milestone, or any
 * single select or iteration field besides the one that makes the columns.
 */

export type Grouping = string

const FIXED = [
  { value: 'assignee', label: 'Assignees' },
  { value: 'repository', label: 'Repositories' },
  { value: 'milestone', label: 'Milestones' },
]

const isIteration = (field: Field) => field.dataType === 'ITERATION' || !!field.configuration
const isSelect = (field: Field) => field.dataType === 'SINGLE_SELECT' || !!field.options

/** The groupings a project offers. */
export function groupings(project: Project, columnsField: string | undefined) {
  const fields = project.fields
    .filter((field) => field.id !== columnsField && (isSelect(field) || isIteration(field)))
    .map((field) => ({ value: `field:${field.id}`, label: field.name.slice(0, 100) }))
  return [...FIXED, ...fields, { value: 'none', label: 'No swimlanes' }].slice(0, 200)
}

/** The lane an item goes in, and where that lane goes among the others. */
interface Placed {
  lane: BoardLane
  /** Lower first; lanes alike in it keep the order they were met in. */
  order: number | string
  /** A lane for items without one, which goes last. */
  last?: boolean
}

const short = (text: string) => text.slice(0, 200)

function placer(project: Project, grouping: Grouping): ((item: Item) => Placed) | undefined {
  if (grouping === 'assignee') {
    return ({ content }) => {
      const person = content?.assignees?.nodes[0]
      if (!person) return { lane: { id: 'assignee:', title: 'Unassigned' }, order: 0, last: true }
      return {
        lane: { id: `assignee:${person.login}`, title: short(person.name || person.login) },
        order: person.login.toLowerCase(),
      }
    }
  }
  if (grouping === 'repository') {
    return ({ content }) => {
      const name = content?.repository?.nameWithOwner
      if (!name) return { lane: { id: 'repository:', title: 'Drafts' }, order: 0, last: true }
      return { lane: { id: `repository:${name}`, title: short(name) }, order: name.toLowerCase() }
    }
  }
  if (grouping === 'milestone') {
    return ({ content }) => {
      const milestone = content?.milestone
      if (!milestone)
        return { lane: { id: 'milestone:', title: 'No milestone' }, order: 0, last: true }
      const repository = content?.repository?.nameWithOwner ?? ''
      return {
        lane: {
          id: `milestone:${repository}:${milestone.title}`.slice(0, 200),
          title: short(milestone.title),
          ...(repository ? { subtitle: short(repository) } : {}),
        },
        order: milestone.title.toLowerCase(),
      }
    }
  }
  const fieldId = grouping.startsWith('field:') ? grouping.slice('field:'.length) : undefined
  const field = project.fields.find((one) => one.id === fieldId)
  if (!field) return undefined
  const none = (): Placed => ({
    lane: { id: `${grouping}:`, title: short(`No ${field.name}`) },
    order: 0,
    last: true,
  })
  if (isIteration(field)) {
    return (item) => {
      const value = iterationOf(item, field.id)
      if (!value?.iterationId) return none()
      return {
        lane: { id: `${grouping}:${value.iterationId}`, title: short(value.title ?? '') },
        order: value.startDate ?? '',
      }
    }
  }
  return (item) => {
    const value = optionOf(item, field.id)
    if (!value?.optionId) return none()
    const order = field.options?.findIndex((option) => option.id === value.optionId) ?? -1
    return {
      lane: { id: `${grouping}:${value.optionId}`, title: short(value.name ?? '') },
      order: order < 0 ? Number.MAX_SAFE_INTEGER : order,
    }
  }
}

/** The most lanes the app draws. */
const MOST_LANES = 200

/**
 * Each item's lane by its id, and the lanes in order, the lane for items without one last.
 * Nothing for no swimlanes, or a field the project no longer has.
 */
export function swimlanes(project: Project, items: Item[], grouping: Grouping) {
  const laneOf = new Map<string, string>()
  const place = grouping === 'none' ? undefined : placer(project, grouping)
  if (!place) return { lanes: [] as BoardLane[], laneOf }
  const found = new Map<string, Placed & { met: number }>()
  for (const item of items) {
    const placed = place(item)
    laneOf.set(item.id, placed.lane.id)
    if (!found.has(placed.lane.id)) found.set(placed.lane.id, { ...placed, met: found.size })
  }
  const lanes = [...found.values()]
    .sort(
      (a, b) =>
        Number(a.last ?? false) - Number(b.last ?? false) ||
        (typeof a.order === 'number' && typeof b.order === 'number'
          ? a.order - b.order
          : String(a.order).localeCompare(String(b.order))) ||
        a.met - b.met,
    )
    .slice(0, MOST_LANES)
    .map(({ lane }) => lane)
  return { lanes, laneOf }
}
