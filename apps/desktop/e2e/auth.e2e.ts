import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a session starts with the API key from
 * Settings and with Claude Code's own login, and a missing login says how to fix it. Claude
 * Code is replaced by recordings, so the sign-in used is read from the agent log.
 */
const fixturesDir = join(import.meta.dirname, '../../../packages/agent-claude/src/fixtures')
const KEY = `sk-ant-test-${Date.now()}`

let app: RunningApp | undefined
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-auth-')))

afterEach(async () => {
  await app?.close()
  app = undefined
})
afterAll(() => rmSync(fixtures, { recursive: true, force: true }))

/** Launches with a recording, adds a repository and opens a new workspace's chat. */
async function start(recording: string, name: string) {
  const repo = join(fixtures, name)
  mkdirSync(repo)
  execFileSync('git', ['-C', repo, 'init', '--quiet', '--initial-branch', 'main'])
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  ])
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: join(fixturesDir, recording) } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator(`[data-repo="${name}"] > div`).hover()
  await page.getByRole('button', { name: `New workspace in ${name}` }).click()
  await page.locator(`[data-repo="${name}"] [data-state="ready"]`).waitFor({ timeout: 20_000 })
  return app
}

async function openChat(name: string) {
  await page.locator(`[data-repo="${name}"] [data-state="ready"] button[data-row]`).click()
  await page.locator('[role="tab"][data-chat]').first().click()
}

const transcript = () => page.getByTestId('transcript')

async function sendAndWait(message: string) {
  const ended = await transcript().getByTestId('turn-meta').count()
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(message)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => transcript().getByTestId('turn-meta').count(), { timeout: 20_000 })
    .toBe(ended + 1)
}

const agentLog = (running: RunningApp) =>
  readFileSync(join(running.userData, 'logs/agents.log'), 'utf8')

describe('Claude sign-in, end to end in the packaged app', () => {
  it('uses the API key from Settings, then Claude Code’s own login once it’s removed', async () => {
    const running = await start('claude-session.json', 'keyed')
    await running.clickMenuItem('open-settings')
    const mode = page.getByTestId('sign-in-mode')
    await expect.poll(() => mode.textContent()).toContain('uses its own login')
    await page.getByLabel('Anthropic API key').fill(KEY)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByTestId('api-key-saved').waitFor()
    expect(await mode.textContent()).toBe('Claude Code uses the API key below.')
    // The window never gets the key back.
    expect(await page.content()).not.toContain(KEY)

    await openChat('keyed')
    await sendAndWait('Create hello.txt')
    expect(agentLog(running)).toContain('signing in with the API key from Settings')

    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => mode.textContent()).toContain('uses its own login')
    await openChat('keyed')
    await sendAndWait('Again')
    // The session's runner started again for the new sign-in.
    expect(agentLog(running)).toMatch(/API key from Settings[\s\S]*Claude Code’s own login/)
    expect(agentLog(running)).not.toContain(KEY)
  })

  it('explains how to fix a missing login', async () => {
    await start('claude-not-signed-in.json', 'unsigned')
    await openChat('unsigned')
    await sendAndWait('Say hi')
    const alerts = await transcript().getByRole('alert').allTextContents()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toContain('Claude Code couldn’t sign in.')
    expect(alerts[0]).toContain('Not logged in · Please run /login')

    // A stand-in for Claude Code, so signing in opens no real browser.
    const claude = join(fixtures, 'claude')
    writeFileSync(claude, '#!/bin/sh\necho "stand-in: $*"\n', { mode: 0o755 })
    await page.evaluate(
      (value) => window.api.invoke('settings.set', { key: 'claude.executable', value }),
      claude,
    )
    const banner = page.getByTestId('sign-in')
    await banner.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect
      .poll(
        () =>
          page
            .getByTestId('terminal')
            // The screen is drawn on a canvas: the element offers its text.
            .evaluate(
              (element) =>
                (element as Element & { terminalText?: () => string }).terminalText?.() ?? '',
            ),
        { timeout: 20_000 },
      )
      .toContain('stand-in: auth login')

    const ended = await transcript().getByTestId('turn-meta').count()
    await banner.getByRole('button', { name: 'Try again' }).click()
    await expect
      .poll(() => transcript().getByTestId('turn-meta').count(), { timeout: 20_000 })
      .toBe(ended + 1)
    await banner.getByRole('button', { name: 'Use an API key' }).click()
    await page.getByTestId('sign-in-mode').waitFor()
  })
})
