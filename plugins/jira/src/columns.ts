import type { BoardConfiguration, Jira } from './jira.ts'

/** A board's columns, and the statuses each holds. */

export interface Column {
  id: string
  title: string
  wipLimit?: number
  statuses: string[]
}

export const columnsOf = ({ columnConfig }: BoardConfiguration): Column[] =>
  columnConfig.columns.map((column, i) => ({
    // Jira's columns have names and no ids.
    id: `${i}:${column.name}`.slice(0, 200),
    title: column.name.slice(0, 200),
    wipLimit: columnConfig.constraintType === 'issueCount' ? column.max : undefined,
    statuses: column.statuses.map((status) => status.id),
  }))

/**
 * Moves a ticket into a column, by the first of its statuses that the ticket's workflow reaches.
 * A ticket already in the column stays.
 */
export async function moveToColumn(jira: Jira, key: string, column: Column): Promise<void> {
  const transitions = await jira.transitions(key)
  const move = column.statuses
    .map((status) => transitions.find((transition) => transition.to.id === status))
    .find(Boolean)
  if (move) {
    await jira.transition(key, move.id)
    return
  }
  const now = await jira.status(key)
  if (now && column.statuses.includes(now.id)) return
  throw new Error(`Jira doesn’t allow moving ${key} to ${column.title} from its status.`)
}
