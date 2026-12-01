import { join } from 'node:path'
import {
  type BrowserToolName,
  browserToolInputs,
  type HostCallInput,
  SESSION_TOOLS_SERVER,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { browserServerTools, createBrowser } from './tools.ts'

/** Which of the preview's calls happen, and which need the user's yes. */

const dir = fixtureDir()
let db: Database
let workspaceId = ''
let port = 0
const STAGING = 'https://staging.example.com'

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const paths: WorkspacePaths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
  const { repo } = await db.write('addRepo', await inspectRepository(initRepo(dir.path('repo'))))
  await db.write('updateRepo', { id: repo.id, previewUrls: [`${STAGING}/app`] })
  const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
  const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
  const workspace = await created.initialized
  workspaceId = workspace.id
  port = workspace.port ?? 0
}, 30_000)
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** The tools over a stand-in for main, whose one tab is on `at`. */
function setup({ at = 'http://localhost:3000/', enabled = true } = {}) {
  const tab = { url: at }
  const calls: HostCallInput<'preview.agent'>[] = []
  const browser = createBrowser({
    db,
    enabled: () => enabled,
    host: () => ({
      call: (async (_method: string, input: HostCallInput<'preview.agent'>) => {
        if (input.operation.kind === 'where') return { result: { url: tab.url } }
        calls.push(input)
        return {
          result: { ok: true },
          ...(input.operation.kind === 'screenshot' && { screenshot: 'aGk=' }),
        }
      }) as never,
    }),
  })
  const caller = { sessionId: 'chat', workspaceId }
  const tools = browserServerTools(browser, caller)
  const run = (name: BrowserToolName, input: Record<string, unknown> = {}) => {
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`no ${name}`)
    return tool.run(z.object(browserToolInputs[name]).parse(input))
  }
  const ask = (name: BrowserToolName, input: Record<string, unknown> = {}, planning = false) =>
    browser.askBefore(caller, `mcp__${SESSION_TOOLS_SERVER}__${name}`, input, planning)
  return { tab, calls, run, ask, browser, tools }
}

const click = { actions: [{ action: 'click', ref: 'ref_1', summary: 'Press it' }] }

describe('browser tools', () => {
  it('offers the eight tools, saying which only read', () => {
    const { tools } = setup()
    expect(tools.map((t) => t.name)).toEqual(Object.keys(browserToolInputs))
    expect(tools.filter((t) => t.readOnly).map((t) => t.name)).toEqual([
      'browser_tabs',
      'browser_snapshot',
      'browser_screenshot',
      'browser_wait_for',
    ])
  })

  it('use pages on this Mac without asking', async () => {
    const { run, ask, calls } = setup()
    for (const [name, input] of [
      ['browser_open', { port }],
      ['browser_navigate', { url: 'localhost:4000/x' }],
      ['browser_snapshot', {}],
      ['browser_act', click],
      ['browser_evaluate', { expression: '1' }],
    ] as const) {
      expect(await ask(name, input)).toBeUndefined()
      await run(name, input)
    }
    expect(calls.map((c) => [c.operation.kind, c.permitted])).toEqual([
      ['open', []],
      ['navigate', []],
      ['snapshot', []],
      ['act', []],
      ['evaluate', []],
    ])
    expect(calls[0]?.operation).toMatchObject({ url: `http://localhost:${port}/` })
    expect(calls[1]?.operation).toMatchObject({ url: 'http://localhost:4000/x' })
    expect(calls[0]?.sites).toEqual([`${STAGING}/app`])
  })

  it('answer a screenshot with the picture', async () => {
    const { run } = setup()
    expect(await run('browser_screenshot')).toMatchObject({
      images: [{ data: 'aGk=', mimeType: 'image/jpeg' }],
    })
  })

  it('refuse sites that aren’t listed, without asking', async () => {
    const { run, ask, calls } = setup()
    const input = { url: 'https://example.org/' }
    expect(await ask('browser_open', input)).toBeUndefined()
    await expect(run('browser_open', input)).rejects.toThrow(/only opens servers on this Mac/)
    await expect(run('browser_open', {})).rejects.toThrow(/Give a url or a port/)
    await expect(run('browser_navigate', {})).rejects.toThrow(/Give a url, or an action/)
    expect(calls).toEqual([])
  })

  it('need a yes for each call on a listed site', async () => {
    const { run, ask, calls } = setup()
    const input = { url: `${STAGING}/settings` }
    await expect(run('browser_open', input)).rejects.toThrow(/needs the user’s approval/)
    const needed = await ask('browser_open', input)
    expect(needed?.note).toContain('staging.example.com')
    // Asking alone gives nothing.
    await expect(run('browser_open', input)).rejects.toThrow(/approval/)
    needed?.approved()
    // A yes for opening isn't one for anything else.
    await expect(run('browser_navigate', input)).rejects.toThrow(/approval/)
    await run('browser_open', input)
    expect(calls.map((c) => c.permitted)).toEqual([[STAGING]])
    // And is used up.
    await expect(run('browser_open', input)).rejects.toThrow(/approval/)
  })

  it('go by where the tab is, when the call runs as well as when it’s asked about', async () => {
    const { run, ask, tab, calls } = setup({ at: `${STAGING}/` })
    expect(await ask('browser_snapshot')).toBeDefined()
    expect(await ask('browser_act', click)).toBeDefined()
    // The page moved after the call was let through as local.
    tab.url = 'http://localhost:3000/'
    expect(await ask('browser_act', click)).toBeUndefined()
    tab.url = `${STAGING}/delete`
    await expect(run('browser_act', click)).rejects.toThrow(/may have moved/)
    expect(calls).toEqual([])
  })

  it('ask in plan mode before changing even a local page', async () => {
    const { ask } = setup()
    expect((await ask('browser_act', click, true))?.note).toContain('Plan mode')
    expect(await ask('browser_evaluate', { expression: '1' }, true)).toBeDefined()
    expect(await ask('browser_snapshot', {}, true)).toBeUndefined()
  })

  it('stop once agents may not use previews', async () => {
    const { run, ask, calls } = setup({ enabled: false })
    expect(await ask('browser_open', { url: STAGING })).toBeUndefined()
    await expect(run('browser_open', { port })).rejects.toThrow(/turned off/)
    expect(calls).toEqual([])
  })
})
