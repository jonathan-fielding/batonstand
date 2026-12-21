import type { DatabaseSync } from 'node:sqlite'
import type { UsageRecord } from './events.ts'

/**
 * What it keeps: each event for a few weeks, and totals for each day for a year. The totals'
 * names are the events' own choices from fixed lists, so nothing else can be among them.
 */

export const TOTAL_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000

/** The day a time falls on, where the user is. */
export function dayOf(time: number): string {
  const date = new Date(time)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** `days` days back from a time's own day, today counting as one. */
export function daysBack(now: number, days: number): string {
  const date = new Date(now)
  date.setDate(date.getDate() - (days - 1))
  return dayOf(date.getTime())
}

export const DURATIONS = [
  { name: 'under 10s', under: 10_000 },
  { name: '10–30s', under: 30_000 },
  { name: '30s–1m', under: 60_000 },
  { name: '1–2m', under: 120_000 },
  { name: '2–5m', under: 300_000 },
  { name: '5–15m', under: 900_000 },
  { name: '15m or more', under: Number.POSITIVE_INFINITY },
] as const

interface Total {
  metric: string
  dimension: string
  /** Added up, and the largest kept: such as milliseconds. */
  value?: number
}

/** The totals an event adds one to. */
export function totalsOf(record: UsageRecord, at: number): Total[] {
  switch (record.name) {
    case 'usage.launch':
      return [{ metric: 'launches', dimension: record.event.version }]
    case 'usage.chat.started':
      return [
        { metric: 'chats', dimension: record.event.model },
        { metric: 'chatPlaces', dimension: record.event.changeCode ? 'in a change' : 'alone' },
      ]
    case 'usage.message.sent': {
      const { source, mode } = record.event
      const date = new Date(at)
      return [
        { metric: 'messages', dimension: source },
        { metric: 'modes', dimension: record.event.planMode ? 'plan' : mode },
        // When the user is at work, not when agents or plugins are.
        ...(source === 'user'
          ? [{ metric: 'hours', dimension: `${date.getDay()}-${date.getHours()}` }]
          : []),
      ]
    }
    case 'usage.turn.finished': {
      const { outcome, durationMs, model } = record.event
      const bucket = DURATIONS.find((one) => durationMs < one.under) ?? DURATIONS[0]
      return [
        { metric: 'turns', dimension: outcome, value: durationMs },
        { metric: 'turnModels', dimension: model },
        { metric: 'turnTimes', dimension: bucket.name, value: durationMs },
        { metric: 'turnPlaces', dimension: record.event.changeCode ? 'in a change' : 'alone' },
      ]
    }
    case 'usage.tool.used':
      return [{ metric: 'tools', dimension: toolName(record.event) }]
    case 'usage.approval.decided':
      return [
        { metric: 'approvals', dimension: record.event.decision },
        { metric: 'approvalScopes', dimension: record.event.scope },
      ]
    case 'usage.workspace.changed':
      return [{ metric: 'workspaces', dimension: record.event.action }]
    case 'usage.change.created': {
      const { workspaces, fromTicket } = record.event
      return [
        { metric: 'changes', dimension: 'started' },
        { metric: 'changeSizes', dimension: workspaces >= 4 ? '4 or more' : String(workspaces) },
        { metric: 'changeOrigins', dimension: fromTicket ? 'from a ticket' : 'by hand' },
      ]
    }
    case 'usage.change.workspace':
      return [{ metric: 'changeWorkspaces', dimension: record.event.action }]
    case 'usage.change.message':
      return [{ metric: 'changeMessages', dimension: 'coordinator to agent' }]
    case 'usage.change.shipped': {
      const { stage, durationMs, breaking } = record.event
      return [
        { metric: 'changesShipped', dimension: stage, value: durationMs },
        ...(breaking ? [{ metric: 'changeBreaking', dimension: stage }] : []),
      ]
    }
    case 'usage.change.archived':
      return [{ metric: 'changes', dimension: 'archived' }]
    case 'usage.pullRequest':
      return [{ metric: 'pullRequests', dimension: record.event.state }]
    case 'usage.ui.used':
      return [{ metric: 'surfaces', dimension: record.event.surface }]
    case 'usage.error':
      return [{ metric: 'errors', dimension: `${record.event.area}: ${record.event.code}` }]
    case 'usage.plugin.changed':
      return [{ metric: 'plugins', dimension: `${record.event.kind} ${record.event.action}` }]
  }
}

const toolName = ({ tool, mcpServer }: { tool: string; mcpServer?: string }) =>
  mcpServer ? `mcp: ${mcpServer}` : tool

export interface Row {
  dimension: string
  count: number
  sum: number
  max: number
  /** The latest day it happened. */
  last: string
}

export interface Summary {
  since: string
  /** By metric, most first. */
  totals: Record<string, Row[]>
  /** Turns each day, for days that had any. */
  turnsByDay: { day: string; count: number }[]
  /** Over the events still kept; null with no turns among them. */
  turnsPerChat: number | null
}

export function createStore(db: DatabaseSync) {
  const insert = db.prepare('INSERT INTO raw (ts, name, payload) VALUES (?, ?, ?)')
  const add = db.prepare(`
    INSERT INTO daily (day, metric, dimension, count, sum, max) VALUES (?, ?, ?, 1, ?, ?)
    ON CONFLICT (day, metric, dimension) DO UPDATE SET
      count = count + 1, sum = sum + excluded.sum, max = MAX(max, excluded.max)
  `)

  const together = (work: () => void) => {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    record(record: UsageRecord, now: number): void {
      together(() => {
        insert.run(now, record.name, JSON.stringify(record.event))
        for (const { metric, dimension, value = 0 } of totalsOf(record, now)) {
          add.run(dayOf(now), metric, dimension, value, value)
        }
      })
    },
    /** Drops events older than `rawDays`, and totals older than a year. */
    purge(now: number, rawDays: number): void {
      together(() => {
        db.prepare('DELETE FROM raw WHERE ts < ?').run(now - rawDays * DAY_MS)
        db.prepare('DELETE FROM daily WHERE day < ?').run(daysBack(now, TOTAL_DAYS))
      })
    },
    clear(): void {
      together(() => {
        db.exec('DELETE FROM raw')
        db.exec('DELETE FROM daily')
      })
    },
    summary(now: number, days: number): Summary {
      const since = daysBack(now, days)
      const rows = db
        .prepare(`
          SELECT metric, dimension, SUM(count) AS count, SUM(sum) AS sum, MAX(max) AS max,
            MAX(day) AS last
          FROM daily WHERE day >= ? GROUP BY metric, dimension
          ORDER BY count DESC, dimension
        `)
        .all(since) as unknown as (Row & { metric: string })[]
      const totals: Record<string, Row[]> = {}
      for (const { metric, dimension, count, sum, max, last } of rows) {
        totals[metric] ??= []
        totals[metric].push({ dimension, count, sum, max, last })
      }
      const turnsByDay = db
        .prepare(`
          SELECT day, SUM(count) AS count FROM daily
          WHERE metric = 'turns' AND day >= ? GROUP BY day ORDER BY day
        `)
        .all(since)
        .map((row) => ({ day: String(row.day), count: Number(row.count) }))
      const start = new Date(`${since}T00:00:00`).getTime()
      const chats = db
        .prepare(`
          SELECT COUNT(*) AS turns, COUNT(DISTINCT json_extract(payload, '$.chatKey')) AS chats
          FROM raw WHERE name = 'usage.turn.finished' AND ts >= ?
        `)
        .get(start) as { turns: number; chats: number }
      return {
        since,
        totals,
        turnsByDay,
        turnsPerChat: chats.chats > 0 ? chats.turns / chats.chats : null,
      }
    },
  }
}
export type Store = ReturnType<typeof createStore>
