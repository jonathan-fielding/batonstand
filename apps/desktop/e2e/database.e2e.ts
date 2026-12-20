import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

let app: RunningApp

beforeAll(async () => {
  app = await launchApp()
  await backendPid(app.page)
}, 30_000)

afterAll(async () => {
  await app?.close()
})

/** Queries the app's database with macOS's own sqlite3, read-only. */
const query = (sql: string) =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', join(app.userData, 'batonstand.db'), sql], {
    encoding: 'utf8',
  }).trim()

describe('database, end to end in the packaged app', () => {
  it('is created and migrated in the app data folder', () => {
    expect(existsSync(join(app.userData, 'batonstand.db'))).toBe(true)
    expect(
      query("select name from sqlite_master where type = 'table' order by name").split('\n'),
    ).toEqual([
      '__drizzle_migrations',
      'artifact_template_versions',
      'artifact_templates',
      'artifact_versions',
      'artifacts',
      'change_refs',
      'changes',
      'mcp_servers',
      'project_repos',
      'pull_requests',
      'repos',
      'review_comments',
      'session_events',
      'sessions',
      'settings',
      'sidebar_groups',
      'sidebar_sections',
      'spotlights',
      'terminals',
      'viewed_files',
      'workspace_checkouts',
      'workspaces',
    ])
    expect(query('pragma journal_mode')).toBe('wal')
  })

  it('stores a setting through the writer thread and keeps it across a backend crash', async () => {
    const set = await app.page.evaluate(() =>
      window.api.invoke('settings.set', { key: 'e2e.check', value: { saved: true } }),
    )
    expect(set).toEqual({ ok: true, value: { version: 1 } })

    const pid = await backendPid(app.page)
    process.kill(pid, 'SIGKILL')
    const restarted = await backendPid(app.page)
    expect(restarted).not.toBe(pid)

    const get = await app.page.evaluate(() =>
      window.api.invoke('settings.get', { key: 'e2e.check' }),
    )
    expect(get).toEqual({ ok: true, value: { value: { saved: true }, version: 1 } })
  })

  it('logged no backend errors', () => {
    expect(app.output()).not.toMatch(/\[backend\] (database|.*Error)|Cannot find module/)
  })
})
