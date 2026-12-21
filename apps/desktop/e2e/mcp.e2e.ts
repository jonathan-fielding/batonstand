import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type FakeMcpServer, startFakeMcp } from '@batonstand/backend/fake-mcp'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: servers set up in Settings, their secrets, the
 * sign-in, a repository's exclusions, and a chat calling a server's tool. The chat and the
 * stand-in for Claude Code are replayed; the calls to the servers are real.
 */
let app: RunningApp
let page: Page
let docs: FakeMcpServer
let guarded: FakeMcpServer
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-mcp-')))
const userData = join(fixtures, 'user-data')
const repo = join(fixtures, 'loom')

const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const settings = () => page.getByRole('region', { name: 'MCP servers' })
const server = (name: string) => settings().locator(`li[data-server="${name}"]`)
const toolCalls = () => docs.calls.filter((call) => call.method === 'tools/call')
/** The shown chat's turn has finished. */
const turnDone = () =>
  expect.poll(() => page.getByTestId('turn-meta').count(), { timeout: 20_000 }).toBe(1)

/** A turn that calls the server's tool, really. */
const turn = (turnId: string) => {
  const session_id = '55555555-5555-4555-8555-000000000001'
  const common = (n: number) => ({
    session_id,
    uuid: `00000000-0000-4000-8000-${turnId}0000000${n}`,
    parent_tool_use_id: null,
  })
  return {
    turnId,
    prompt: turnId,
    runTools: true,
    messages: [
      { type: 'system', subtype: 'init', ...common(1), cwd: '/w', model: 'claude-haiku-5-5' },
      {
        type: 'assistant',
        ...common(2),
        message: {
          id: `msg_${turnId}`,
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: `call_${turnId}`,
              name: 'mcp__docs__shout',
              input: { word: 'loom' },
            },
          ],
        },
      },
      {
        type: 'user',
        ...common(3),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: `call_${turnId}`, content: 'not run' }],
        },
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done.',
        num_turns: 1,
        duration_ms: 100,
        ...common(4),
      },
    ],
  }
}

async function openSettings() {
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'MCP servers' })
    .click()
  await settings().waitFor()
}

async function addServer(name: string, url: string, auth: string, token?: string) {
  await settings().getByRole('button', { name: 'Add server' }).click()
  const form = settings().getByRole('form', { name: 'Add a server' })
  await form.getByLabel('Name', { exact: true }).fill(name)
  await form.getByLabel('URL').fill(url)
  await form.getByLabel('Authentication').selectOption({ label: auth })
  if (token) await form.getByLabel('Token', { exact: true }).fill(token)
  await form.getByRole('button', { name: 'Save' }).click()
  await server(name).waitFor()
}

beforeAll(async () => {
  docs = await startFakeMcp({ headers: { authorization: 'Bearer e2e-secret-token' } })
  guarded = await startFakeMcp({ oauth: true })
  mkdirSync(userData)
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ])
  git('init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'x')
  const recording = join(fixtures, 'recording.json')
  writeFileSync(recording, JSON.stringify({ turns: [turn('0001'), turn('0002')] }))
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: recording } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div > button:not([aria-expanded])').first().waitFor()
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  await Promise.all([docs?.close(), guarded?.close()])
  rmSync(fixtures, { recursive: true, force: true })
})

describe('MCP servers, end to end in the packaged app', () => {
  it('adds a server with a token, and connects to it only when asked', async () => {
    await openSettings()
    await addServer('docs', docs.url, 'Bearer token', 'e2e-secret-token')
    expect(docs.calls).toEqual([])
    await settings().getByRole('button', { name: 'Check connections' }).click()
    await expect
      .poll(() => server('docs').textContent(), { timeout: 20_000 })
      .toContain('Connected · 1 tool')
    expect(await settings().textContent()).not.toContain('e2e-secret-token')
  })

  it('keeps the token encrypted: nowhere on disk as it was typed', () => {
    expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).toContain('mcp.')
    // grep exits 1 when nothing holds it.
    const found = spawnSync('grep', ['-rl', 'e2e-secret-token', userData], { encoding: 'utf8' })
    expect(found.stdout).toBe('')
    expect(found.status).toBe(1)
  })

  it('signs in through the browser to one that uses OAuth', async () => {
    await addServer('guarded', guarded.url, 'Sign in (OAuth)')
    await server('guarded').getByRole('button', { name: 'Sign in' }).click()
    await expect
      .poll(() => server('guarded').textContent(), { timeout: 20_000 })
      .toContain('Approve it in your browser.')
    await shot('mcp-signing-in')
    const approve = new URL('/authorize', guarded.url).href
    await expect.poll(() => app.opened()).toContain(approve)
    // The user approves.
    await fetch(approve)
    await expect
      .poll(() => server('guarded').textContent(), { timeout: 20_000 })
      .toContain('Connected · 1 tool')
    await shot('mcp-settings')
  })

  it('gives a chat the server’s tools', async () => {
    await page.locator('[data-repo="loom"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in loom' }).click()
    const row = page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]')
    await row.waitFor({ timeout: 20_000 })
    await row.click()
    // A workspace just made shows its log until a tab is chosen.
    await page.locator('[role="tab"][data-chat]').click()
    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('shout')
    await composer.press('Enter')
    await turnDone()

    expect(toolCalls()).toHaveLength(1)
    expect(toolCalls()[0]).toMatchObject({
      args: { word: 'loom' },
      headers: { authorization: 'Bearer e2e-secret-token' },
    })
    await shot('mcp-chat')
  })

  it('leaves a server out of a repository that says so, from the next chat', async () => {
    await page.locator('[data-repo="loom"] > div > button:not([aria-expanded])').first().click()
    const form = page.getByRole('region', { name: 'Repository loom' })
    await form.getByRole('checkbox', { name: 'Use docs in this repository' }).click()
    await shot('mcp-repository')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => form.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true)

    await page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]').click()
    await app.clickMenuItem('new-chat')
    // The new tab, empty, before typing into it.
    await expect.poll(() => page.locator('[role="tab"][data-chat]').count()).toBe(2)
    await expect.poll(() => page.getByTestId('turn-meta').count()).toBe(0)
    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('shout again')
    await composer.press('Enter')
    await turnDone()
    expect(toolCalls()).toHaveLength(1)
  })

  it('removes a server and its secret', async () => {
    await openSettings()
    await server('docs').getByRole('button', { name: 'Remove docs' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => server('docs').count()).toBe(0)
    expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain('mcp.')
  })
})
