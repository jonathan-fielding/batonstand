import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import type { UsageRecord } from './events.ts'
import { createStore, daysBack } from './store.ts'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-06-15T10:00:00').getTime()
const chatKey = 'a'.repeat(32)

function store() {
  const db = new DatabaseSync(':memory:')
  for (const { name, columns, primaryKey } of packageJson.batonstand.contributes.tables) {
    const parts = columns.map((column) => `${column.name} ${column.type}`)
    if (primaryKey) parts.push(`PRIMARY KEY (${primaryKey.join(', ')})`)
    db.exec(`CREATE TABLE ${name} (${parts.join(', ')})`)
  }
  return { db, ...createStore(db) }
}

const turn = (durationMs: number, outcome: 'completed' | 'error' = 'completed'): UsageRecord => ({
  name: 'usage.turn.finished',
  event: {
    chatKey,
    model: 'opus',
    durationMs,
    toolCalls: 1,
    approvalsAsked: 0,
    approvalsDenied: 0,
    outcome,
  },
})

describe('what’s kept', () => {
  it('adds each event to its day’s totals, as many as there were', () => {
    const { record, summary, db } = store()
    record(turn(5000), NOW)
    record(turn(45_000), NOW)
    record(turn(500_000, 'error'), NOW - DAY)
    record({ name: 'usage.tool.used', event: { chatKey, tool: 'mcp', mcpServer: 'docs' } }, NOW)
    const { totals, turnsByDay, turnsPerChat } = summary(NOW, 7)
    expect(totals.turns).toMatchObject([
      { dimension: 'completed', count: 2, sum: 50_000, max: 45_000 },
      { dimension: 'error', count: 1 },
    ])
    expect(totals.tools).toMatchObject([{ dimension: 'mcp: docs', count: 1 }])
    expect(turnsByDay).toEqual([
      { day: '2026-06-14', count: 1 },
      { day: '2026-06-15', count: 2 },
    ])
    expect(turnsPerChat).toBe(3)
    const raw = db.prepare("SELECT COUNT(*) AS n FROM raw WHERE name LIKE '%turn%'").get()
    expect(raw).toEqual({ n: 3 })
  })

  it('counts only your own messages in when you work', () => {
    const { record, summary } = store()
    for (const source of ['user', 'agent'] as const) {
      record(
        { name: 'usage.message.sent', event: { chatKey, source, mode: 'normal', planMode: false } },
        NOW,
      )
    }
    expect(summary(NOW, 7).totals.hours).toMatchObject([{ dimension: '1-10', count: 1 }])
  })

  it('drops events after their days, keeping totals for a year', () => {
    const { record, purge, summary, db } = store()
    record(turn(1), NOW - 40 * DAY)
    record(turn(1), NOW - 400 * DAY)
    record(turn(1), NOW)
    purge(NOW, 30)
    expect(db.prepare('SELECT COUNT(*) AS n FROM raw').get()).toEqual({ n: 1 })
    expect(summary(NOW, 90).totals.turns?.[0]?.count).toBe(2)
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM daily WHERE day < ?').get(daysBack(NOW, 365)),
    ).toEqual({ n: 0 })
  })

  it('can all be deleted', () => {
    const { record, clear, summary } = store()
    record(turn(1), NOW)
    clear()
    expect(summary(NOW, 90)).toMatchObject({ totals: {}, turnsByDay: [], turnsPerChat: null })
  })
})

describe('its code', () => {
  const sources = ['src', 'ui'].flatMap((folder) =>
    readdirSync(join(import.meta.dirname, '..', folder))
      .filter((file) => /\.(ts|js|html|css)$/.test(file) && !file.endsWith('.test.ts'))
      .map((file) => join(folder, file)),
  )

  it.each(sources)('%s does no networking of its own', (file) => {
    const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8')
    expect(text).not.toMatch(
      /node:(net|https?|http2|dns|tls|dgram|child_process)|\bfetch\s*\(|WebSocket|XMLHttpRequest|sendBeacon|EventSource|ctx\.http/,
    )
    expect(text.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\//)
  })

  it('asks to hear usage, and for nothing else', () => {
    expect(packageJson.batonstand.permissions).toEqual({ events: ['usage'] })
  })
})

describe('changes', () => {
  const changeCode = 'b'.repeat(32)
  it('counts what happens to changes, and how long they take to ship', () => {
    const { record, summary } = store()
    record(
      {
        name: 'usage.change.created',
        event: { changeCode, workspaces: 2, repositories: 2, fromTicket: true },
      },
      NOW,
    )
    record(
      {
        name: 'usage.change.shipped',
        event: { changeCode, stage: 'open', durationMs: 60_000, breaking: false },
      },
      NOW,
    )
    record(
      {
        name: 'usage.change.shipped',
        event: { changeCode, stage: 'merged', durationMs: 180_000, breaking: true },
      },
      NOW,
    )
    record({ name: 'usage.change.workspace', event: { changeCode, action: 'added' } }, NOW)
    record({ name: 'usage.change.message', event: { changeCode } }, NOW)
    record({ name: 'usage.change.archived', event: { changeCode } }, NOW)
    record({ ...turn(1000), event: { ...turn(1000).event, changeCode } } as UsageRecord, NOW)
    record(turn(1000), NOW)
    const { totals } = summary(NOW, 7)
    expect(totals.changes).toMatchObject([{ dimension: 'archived' }, { dimension: 'started' }])
    expect(totals.changeSizes).toMatchObject([{ dimension: '2', count: 1 }])
    expect(totals.changeOrigins).toMatchObject([{ dimension: 'from a ticket' }])
    expect(totals.changesShipped).toMatchObject([
      { dimension: 'merged', sum: 180_000 },
      { dimension: 'open', sum: 60_000 },
    ])
    expect(totals.changeBreaking).toMatchObject([{ dimension: 'merged', count: 1 }])
    expect(totals.turnPlaces).toMatchObject([{ count: 1 }, { count: 1 }])
  })
})
