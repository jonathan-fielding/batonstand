import type { BoardLane } from '@batonstand/extension-api'
import type { Issue } from './jira.ts'

/** A board's swimlanes, as Jira draws them: by epic, priority or assignee. */

export const GROUPINGS = [
  { value: 'epic', label: 'Epics' },
  { value: 'priority', label: 'Priorities' },
  { value: 'assignee', label: 'Assignees' },
  { value: 'none', label: 'No swimlanes' },
] as const
export type Grouping = (typeof GROUPINGS)[number]['value']

export const isGrouping = (value: unknown): value is Grouping =>
  GROUPINGS.some((one) => one.value === value)

/** The lane an issue goes in, and where that lane goes among the others. */
interface Placed {
  lane: BoardLane
  /** Lower first; lanes alike in it keep the order they were met in. */
  order: number | string
  /** A lane for issues without one, which goes last. */
  last?: boolean
  /** The issue is what the lane is named for: its name stands for it, and it isn't a card. */
  heads?: boolean
}

const isEpic = (type: { name?: string; hierarchyLevel?: number } | undefined) =>
  type?.hierarchyLevel === 1 || (type?.hierarchyLevel === undefined && type?.name === 'Epic')

const short = (text: string) => text.slice(0, 200)

function epicLane({ key, fields }: Issue): Placed {
  const epic = (id: string, summary: string | undefined): Placed => ({
    lane: { id: `epic:${id}`, title: short(summary || id), subtitle: id },
    order: 0,
  })
  // An epic heads its own lane.
  if (isEpic(fields.issuetype)) return { ...epic(key, fields.summary), heads: true }
  // Team-managed projects, and company-managed ones on Cloud now, give the epic as the parent.
  const { parent } = fields
  if (parent && isEpic(parent.fields?.issuetype)) return epic(parent.key, parent.fields?.summary)
  if (fields.epic?.key) return epic(fields.epic.key, fields.epic.summary || fields.epic.name)
  return { lane: { id: 'epic:', title: 'No epic' }, order: 0, last: true }
}

function priorityLane({ fields: { priority } }: Issue): Placed {
  if (!priority?.name)
    return { lane: { id: 'priority:', title: 'No priority' }, order: 0, last: true }
  const id = priority.id ?? priority.name
  // Jira numbers its priorities from the highest; any added later come after them.
  const order = Number(priority.id)
  return {
    lane: { id: `priority:${id}`, title: short(priority.name) },
    order: Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER,
  }
}

function assigneeLane({ fields: { assignee } }: Issue): Placed {
  const name = assignee?.displayName
  if (!assignee || !name)
    return { lane: { id: 'assignee:', title: 'Unassigned' }, order: 0, last: true }
  return {
    lane: { id: `assignee:${assignee.accountId ?? assignee.name ?? name}`, title: short(name) },
    order: name.toLocaleLowerCase(),
  }
}

/** The most lanes the app draws; cards of any more go in a lane of their own. */
const MOST_LANES = 200

const PLACE = { epic: epicLane, priority: priorityLane, assignee: assigneeLane }

/** The epic a lane is for; undefined for the lane of tickets without one. */
export const laneEpic = (laneId: string) => laneId.replace(/^epic:/, '') || undefined

/**
 * Each issue's lane by its key, the issues that head a lane instead of being in it, and the
 * lanes in order: those that hold or are headed by an issue, the lane for issues without one
 * last. Nothing for no swimlanes.
 */
export function swimlanes(issues: Issue[], grouping: Grouping) {
  const laneOf = new Map<string, string>()
  const heads = new Set<string>()
  if (grouping === 'none') return { lanes: [] as BoardLane[], laneOf, heads }
  const place = PLACE[grouping]
  const found = new Map<string, Placed & { met: number }>()
  for (const issue of issues) {
    const placed = place(issue)
    if (placed.heads) heads.add(issue.key)
    else laneOf.set(issue.key, placed.lane.id)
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
  return { lanes, laneOf, heads }
}
