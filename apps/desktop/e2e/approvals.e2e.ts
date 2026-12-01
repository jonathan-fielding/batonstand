import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a recorded Claude session: with tool approvals
 * on, a tool call waits on a card; ⌫ denies it and the model is told; ⌘↵ always allows it.
 * (That an edit outside the workspace is refused, and that "always allow" saves only an allow
 * rule, are unit-tested in agent-claude, and were checked against the real Claude Code.)
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-approvals-')))

beforeAll(async () => {
  const repo = join(fixtures, 'shed')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet', '--initial-branch', 'main')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  )
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="shed"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in shed' }).click()
  await page.locator('[data-repo="shed"] [data-state="ready"]').waitFor({ timeout: 20_000 })
}, 40_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')
const card = () => page.getByTestId('approval')
const turnsEnded = () => transcript().getByTestId('turn-meta').count()

async function send(message: string) {
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(message)
  await page.keyboard.press('Enter')
}

describe('tool approvals, end to end in the packaged app', () => {
  it('asks before a tool call when turned on; ⌫ denies, ⌘↵ always allows', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByLabel('Ask before tool calls').click()
    await expect.poll(() => page.getByLabel('Ask before tool calls').isChecked()).toBe(true)
    await page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()

    // t1 runs a command: it waits for the user.
    await send('Create hello.txt')
    await card().waitFor({ timeout: 15_000 })
    expect(await card().textContent()).toContain("printf 'hello from Batonstand")
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('waiting_for_user')
    const row = page.locator('[data-repo="shed"] li[data-workspace]')
    await expect.poll(() => row.getAttribute('data-status')).toBe('waiting')
    // The card has the focus: ⌫ denies.
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
      .toBe('approval')
    await page.keyboard.press('Backspace')
    await expect.poll(() => card().count()).toBe(0)
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(1)
    expect(await transcript().textContent()).toContain('The user declined this tool call.')

    // t2 uses no tools: nothing to ask.
    await send('What is the file called?')
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(2)

    // t3 runs a command: ⌘↵ always allows it, and the turn finishes.
    await send('Append a line')
    await card().waitFor({ timeout: 15_000 })
    const always = card().getByRole('button', { name: /^Always allow/ })
    expect(await always.textContent()).toContain('Bash(printf')
    await card().focus()
    await page.keyboard.press('Meta+Enter')
    await expect.poll(() => card().count()).toBe(0)
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(3)
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('idle')
  }, 90_000)
})
