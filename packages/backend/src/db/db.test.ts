import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type Database,
  DatabaseWriteError,
  openConnection,
  openDatabase,
  runMigrations,
} from './index.ts'

const migrationsFolder = join(import.meta.dirname, '../../drizzle')
const workerPath = new URL('./worker.ts', import.meta.url)

let dir: string
let path: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'baton-db-'))
  path = join(dir, 'nested', 'batonstand.db')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const tables = (dbPath: string) => {
  const { sqlite, close } = openConnection(dbPath, { readonly: true })
  const names = sqlite
    .prepare(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name",
    )
    .all()
    .map((row) => (row as { name: string }).name)
  close()
  return names
}

describe('migrations', { timeout: 20_000 }, () => {
  it('create every table on a fresh database', async () => {
    const db = await openDatabase({ path, migrationsFolder, workerPath })
    await db.close()
    expect(tables(path)).toEqual([
      '__drizzle_migrations',
      'artifact_template_versions',
      'artifact_templates',
      'artifact_versions',
      'artifacts',
      'change_references',
      'change_refs',
      'changes',
      'mcp_servers',
      'pull_requests',
      'repos',
      'review_comments',
      'session_events',
      'sessions',
      'settings',
      'spotlights',
      'terminals',
      'viewed_files',
      'workspaces',
    ])
  })

  it('are a no-op on an up-to-date database', async () => {
    const first = await openDatabase({ path, migrationsFolder, workerPath })
    await first.write('setSetting', { key: 'theme', value: 'dark' })
    await first.close()

    const second = await openDatabase({ path, migrationsFolder, workerPath })
    expect(second.reads.getStoredSetting('theme')).toEqual({ value: 'dark', version: 1 })
    await second.close()
    // Two writer-thread start-ups: slow on a busy CI runner (over 5 s seen).
  }, 20_000)

  it('give workspaces made before them their ports, and repositories their defaults', () => {
    // The migrations as they were before runs and archiving (0008 on).
    const folder = join(dir, 'earlier')
    cpSync(migrationsFolder, folder, { recursive: true })
    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 8)
    writeFileSync(journalPath, JSON.stringify(journal))
    const dbPath = join(dir, 'earlier.db')
    runMigrations(dbPath, folder)
    const before = openConnection(dbPath)
    before.sqlite.exec(`
      insert into repos (id, name, root_path, created_at, updated_at)
        values ('r', 'demo', '/demo', 0, 0);
      insert into workspaces (id, repo_id, name, branch, directory_path, created_at, updated_at)
        values ('a', 'r', 'oak', 'oak', '/oak', 0, 0), ('b', 'r', 'elm', 'elm', '/elm', 0, 0);
    `)
    before.close()

    runMigrations(dbPath, migrationsFolder)
    const after = openConnection(dbPath, { readonly: true })
    const workspaces = after.sqlite.prepare('select id, port, archive from workspaces order by id')
    expect(workspaces.all()).toEqual([
      { id: 'a', port: 55_000, archive: null },
      { id: 'b', port: 55_010, archive: null },
    ])
    expect(after.sqlite.prepare('select run_mode, actions from repos').get()).toEqual({
      run_mode: 'concurrent',
      actions: '[]',
    })
    after.close()
  })

  it('open a database that already had rows pointing at nothing', () => {
    const dbPath = join(dir, 'orphans.db')
    const folder = join(dir, 'before-orphans')
    cpSync(migrationsFolder, folder, { recursive: true })
    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 30)
    writeFileSync(journalPath, JSON.stringify(journal))
    runMigrations(dbPath, folder)
    const before = openConnection(dbPath)
    // A chat of a workspace that isn't there: left by something other than these migrations.
    before.sqlite.pragma('foreign_keys = OFF')
    before.sqlite.exec(
      "insert into sessions (id, workspace_id, agent_type, created_at, updated_at) values ('s', 'gone', 'claude', 0, 0)",
    )
    before.close()
    expect(() => runMigrations(dbPath, migrationsFolder)).not.toThrow()
    expect(() => runMigrations(dbPath, migrationsFolder)).not.toThrow()
  })

  it('put every workspace made before changes into a change of its own, losing nothing', () => {
    // The migrations as they were before changes (0030 on).
    const folder = join(dir, 'before-changes')
    cpSync(migrationsFolder, folder, { recursive: true })
    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 30)
    writeFileSync(journalPath, JSON.stringify(journal))
    const dbPath = join(dir, 'before-changes.db')
    runMigrations(dbPath, folder)
    const before = openConnection(dbPath)
    before.sqlite.exec(`
      insert into repos (id, name, root_path, created_at, updated_at)
        values ('r', 'demo', '/demo', 0, 0);
      insert into workspaces (id, repo_id, name, branch, directory_path, state, created_at, updated_at, archived_at)
        values ('a', 'r', 'oak', 'feat/oak', '/oak', 'ready', 1, 2, null),
               ('b', 'r', 'elm', 'elm', '/elm', 'archived', 3, 4, 5);
      insert into sessions (id, workspace_id, agent_type, created_at, updated_at)
        values ('s', 'a', 'claude', 0, 0);
      insert into session_events (session_id, session_index, event_id, event_type, content, received_at)
        values ('s', 0, 'e', 'userMessage', '{}', 0);
      insert into viewed_files (workspace_id, path, version) values ('a', 'x.ts', 'v');
    `)
    before.close()

    runMigrations(dbPath, migrationsFolder)
    const after = openConnection(dbPath, { readonly: true })
    const all = (query: string) => after.sqlite.prepare(query).all()
    expect(
      all('select id, title, branch, created_at, archived_at from changes order by id'),
    ).toEqual([
      { id: 'a', title: null, branch: 'feat/oak', created_at: 1, archived_at: null },
      { id: 'b', title: null, branch: 'elm', created_at: 3, archived_at: 5 },
    ])
    expect(all('select id, change_id, change_position, state from workspaces order by id')).toEqual(
      [
        { id: 'a', change_id: 'a', change_position: 0, state: 'ready' },
        { id: 'b', change_id: 'b', change_position: 0, state: 'archived' },
      ],
    )
    // Rebuilding the workspaces table deleted nothing that points at it.
    expect(all('select id from sessions')).toEqual([{ id: 's' }])
    expect(all('select event_id from session_events')).toEqual([{ event_id: 'e' }])
    expect(all('select path from viewed_files')).toEqual([{ path: 'x.ts' }])
    expect(all('pragma foreign_key_check')).toEqual([])
    after.close()
  })

  it('turn each project workspace into a change of one workspace per repository', () => {
    // The migrations as they were while projects could still be made (0035 on).
    const folder = join(dir, 'before-split')
    cpSync(migrationsFolder, folder, { recursive: true })
    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < 35)
    writeFileSync(journalPath, JSON.stringify(journal))
    const dbPath = join(dir, 'before-split.db')
    runMigrations(dbPath, folder)
    const before = openConnection(dbPath)
    before.sqlite.exec(`
      insert into repos (id, name, kind, root_path, remote_url, created_at, updated_at)
        values ('web', 'web', 'repository', '/web', 'git@github.com:acme/web.git', 0, 0),
               ('api', 'api', 'repository', '/api', 'https://github.com/acme/api', 0, 0),
               ('p', 'shop', 'project', '/shop', null, 0, 0),
               ('q', 'empty', 'project', '/empty', null, 0, 0);
      insert into project_repos (project_id, repo_id, position) values ('p', 'web', 0), ('p', 'api', 1);
      insert into changes (id, created_at, updated_at) values ('c', 0, 0), ('d', 0, 0), ('e', 0, 0);
      insert into workspaces (id, repo_id, change_id, name, title, branch, directory_path, state, port, created_at, updated_at)
        values ('pw', 'p', 'c', 'oak', 'Checkout flow', 'oak', '/ws/oak', 'ready', 5000, 1, 2),
               ('plain', 'web', 'd', 'elm', null, 'elm', '/ws/elm', 'ready', 5010, 1, 2),
               ('broken', 'q', 'e', 'ash', null, 'ash', '/ws/ash', 'failed', null, 1, 2);
      insert into workspace_checkouts (workspace_id, folder, repo_id, branch, target_branch, position)
        values ('pw', 'api', 'api', 'feat/api', 'develop', 1),
               ('pw', 'web', 'web', 'feat/web', 'main', 0);
      insert into sessions (id, workspace_id, agent_type, created_at, updated_at)
        values ('s', 'pw', 'claude', 0, 0), ('t', 'broken', 'claude', 0, 0);
      insert into session_events (session_id, session_index, event_id, event_type, content, received_at)
        values ('s', 0, 'e', 'userMessage', '{}', 0);
      insert into pull_requests (id, workspace_id, github_repo, number, url, linked_by, linked_at)
        values ('pr1', 'pw', 'acme/api', 7, 'u', 'agent', 0),
               ('pr2', 'pw', 'acme/web', 8, 'u', 'agent', 0);
      insert into viewed_files (workspace_id, path, version) values ('pw', 'web/x.ts', 'v');
    `)
    before.close()

    runMigrations(dbPath, migrationsFolder)
    const after = openConnection(dbPath, { readonly: true })
    const all = (query: string) => after.sqlite.prepare(query).all()
    const one = (query: string) => after.sqlite.prepare(query).get() as Record<string, unknown>
    expect(all('select id, name from repos order by id')).toEqual([
      { id: 'api', name: 'api' },
      { id: 'web', name: 'web' },
    ])
    expect(
      all(
        `select repo_id, change_id, name, title, branch, target_branch, directory_path, port
         from workspaces order by change_id, change_position`,
      ),
    ).toEqual([
      {
        repo_id: 'web',
        change_id: 'c',
        name: 'web',
        title: null,
        branch: 'feat/web',
        target_branch: 'main',
        directory_path: '/ws/oak/web',
        port: 5000,
      },
      {
        repo_id: 'api',
        change_id: 'c',
        name: 'api',
        title: null,
        branch: 'feat/api',
        target_branch: 'develop',
        directory_path: '/ws/oak/api',
        port: null,
      },
      {
        repo_id: 'web',
        change_id: 'd',
        name: 'elm',
        title: null,
        branch: 'elm',
        target_branch: 'main',
        directory_path: '/ws/elm',
        port: 5010,
      },
    ])
    expect(one("select title from changes where id = 'c'")).toEqual({ title: 'Checkout flow' })
    const web = one("select id from workspaces where change_id = 'c' and repo_id = 'web'").id
    const api = one("select id from workspaces where change_id = 'c' and repo_id = 'api'").id
    // The chat goes with the first repository, each pull request with its own.
    expect(all('select id, workspace_id, change_id from sessions order by id')).toEqual([
      { id: 's', workspace_id: web, change_id: null },
      { id: 't', workspace_id: null, change_id: 'e' },
    ])
    expect(all('select event_id from session_events')).toEqual([{ event_id: 'e' }])
    expect(all('select id, workspace_id from pull_requests order by id')).toEqual([
      { id: 'pr1', workspace_id: api },
      { id: 'pr2', workspace_id: web },
    ])
    expect(all('select * from viewed_files')).toEqual([])
    expect(tables(dbPath)).not.toContain('workspace_checkouts')
    expect(tables(dbPath)).not.toContain('project_repos')
    expect(all('pragma foreign_key_check')).toEqual([])
    after.close()
  })

  it('upgrade an existing database and keep its data', () => {
    // A copy of the real migrations plus one more, as a later release would ship.
    const folder = join(dir, 'migrations')
    cpSync(migrationsFolder, folder, { recursive: true })
    const dbPath = join(dir, 'upgrade.db')
    runMigrations(dbPath, folder)
    const before = openConnection(dbPath)
    before.sqlite
      .prepare("insert into settings (key, value, updated_at) values ('kept', '1', 0)")
      .run()
    before.close()

    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    const shipped = journal.entries.length
    const tag = `${String(shipped).padStart(4, '0')}_test_add_column`
    writeFileSync(join(folder, `${tag}.sql`), 'ALTER TABLE `settings` ADD `note` text;')
    journal.entries.push({ ...journal.entries[0], idx: shipped, when: Date.now(), tag })
    writeFileSync(journalPath, JSON.stringify(journal))
    runMigrations(dbPath, folder)

    const after = openConnection(dbPath, { readonly: true })
    const columns = after.sqlite.prepare('pragma table_info(settings)').all() as { name: string }[]
    const kept = after.sqlite.prepare("select value from settings where key = 'kept'").get()
    const applied = after.sqlite.prepare('select count(*) as n from __drizzle_migrations').get()
    after.close()
    expect(columns.map((c) => c.name)).toContain('note')
    expect(kept).toEqual({ value: '1' })
    expect(applied).toEqual({ n: shipped + 1 })
  })
})

describe('database', () => {
  let db: Database
  let sessionId: string

  beforeEach(async () => {
    db = await openDatabase({ path, migrationsFolder, workerPath })
    const repo = await db.write('createRepo', { name: 'demo', rootPath: '/tmp/demo' })
    const workspace = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'tokyo',
      branch: 'tokyo',
      directoryPath: '/tmp/demo-tokyo',
    })
    const session = await db.write('createSession', {
      workspaceId: workspace.id,
      agentType: 'claude',
    })
    sessionId = session.id
  })
  afterEach(() => db.close())

  const event = (eventId: string, text = eventId) => ({
    eventId,
    eventType: 'agent' as const,
    content: { text },
  })

  it('appends events through the writer thread and reads them back in order', async () => {
    const first = await db.write('appendSessionEvents', {
      sessionId,
      events: [event('a'), event('b'), event('c')],
    })
    const second = await db.write('appendSessionEvents', {
      sessionId,
      events: [event('d'), event('e')],
    })
    expect(first.appended.map((e) => e.sessionIndex)).toEqual([0, 1, 2])
    expect(second.appended.map((e) => e.sessionIndex)).toEqual([3, 4])

    const rows = db.reads.listSessionEvents(sessionId)
    expect(rows.map((r) => [r.sessionIndex, r.eventId])).toEqual([
      [0, 'a'],
      [1, 'b'],
      [2, 'c'],
      [3, 'd'],
      [4, 'e'],
    ])
    expect(rows[0]?.content).toEqual({ text: 'a' })
    expect(db.reads.listSessionEvents(sessionId, { fromIndex: 3 }).map((r) => r.eventId)).toEqual([
      'd',
      'e',
    ])
  })

  it('keeps the index dense under many concurrent appends', async () => {
    const batches = Array.from({ length: 20 }, (_, b) =>
      db.write('appendSessionEvents', {
        sessionId,
        events: Array.from({ length: 25 }, (_, i) => event(`${b}-${i}`)),
      }),
    )
    await Promise.all(batches)
    const rows = db.reads.listSessionEvents(sessionId)
    expect(rows).toHaveLength(500)
    expect(rows.map((r) => r.sessionIndex)).toEqual(Array.from({ length: 500 }, (_, i) => i))
    // Each batch's events stay together and in order.
    for (let b = 0; b < 20; b++) {
      const indexes = rows.filter((r) => r.eventId.startsWith(`${b}-`)).map((r) => r.sessionIndex)
      const start = indexes[0] ?? -1
      expect(indexes).toEqual(Array.from({ length: 25 }, (_, i) => start + i))
    }
  })

  it('skips duplicate event ids, stored or repeated in the batch', async () => {
    await db.write('appendSessionEvents', { sessionId, events: [event('a'), event('b')] })
    const result = await db.write('appendSessionEvents', {
      sessionId,
      events: [event('b', 'again'), event('c'), event('c', 'again')],
    })
    expect(result).toEqual({
      appended: [{ eventId: 'c', sessionIndex: 2 }],
      duplicates: ['b', 'c'],
      unknownSession: false,
    })
    const rows = db.reads.listSessionEvents(sessionId)
    expect(rows.map((r) => [r.eventId, r.content])).toEqual([
      ['a', { text: 'a' }],
      ['b', { text: 'b' }],
      ['c', { text: 'c' }],
    ])
  })

  it('stores nothing for an unknown session', async () => {
    const result = await db.write('appendSessionEvents', {
      sessionId: 'missing',
      events: [event('a')],
    })
    expect(result).toEqual({ appended: [], duplicates: [], unknownSession: true })
  })

  it('keeps imported timestamps but caps them at now', async () => {
    const past = Date.now() - 60_000
    await db.write('appendSessionEvents', {
      sessionId,
      events: [
        { ...event('old'), receivedAt: past },
        { ...event('future'), receivedAt: Date.now() + 3_600_000 },
      ],
    })
    const [old, future] = db.reads.listSessionEvents(sessionId)
    expect(old?.receivedAt).toBe(past)
    expect(future?.receivedAt).toBeLessThanOrEqual(Date.now())
  })

  it('puts a new workspace in a change of its own, or after the others in the one it joins', async () => {
    const repo = await db.write('createRepo', { name: 'web', rootPath: '/tmp/web' })
    const alone = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'oak',
      branch: 'feat/oak',
      directoryPath: '/tmp/web-oak',
    })
    expect(alone).toMatchObject({ changeId: alone.id, changePosition: 0 })
    const joined = await db.write('insertWorkspace', {
      repoId: repo.id,
      candidates: ['elm'],
      branchPrefix: '',
      parentDir: '/tmp/web',
      targetBranch: 'main',
      changeId: alone.id,
    })
    expect(joined).toMatchObject({ changeId: alone.id, changePosition: 1 })
    await expect(
      db.write('createWorkspace', {
        repoId: repo.id,
        name: 'ash',
        branch: 'ash',
        directoryPath: '/tmp/web-ash',
        changeId: 'missing',
      }),
    ).rejects.toThrow('No change missing')
  })

  it('bumps a setting’s version on every write', async () => {
    expect(await db.write('setSetting', { key: 'k', value: { a: 1 } })).toEqual({ version: 1 })
    expect(await db.write('setSetting', { key: 'k', value: { a: 2 } })).toEqual({ version: 2 })
    expect(db.reads.getStoredSetting('k')).toEqual({ value: { a: 2 }, version: 2 })
    expect(db.reads.getStoredSetting('missing')).toBeUndefined()
  })

  it('reports constraint failures with SQLite’s code', async () => {
    const failure = db.write('createWorkspace', {
      repoId: 'no-such-repo',
      name: 'x',
      branch: 'x',
      directoryPath: '/tmp/x',
    })
    await expect(failure).rejects.toBeInstanceOf(DatabaseWriteError)
    await expect(failure).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' })
  })
})
