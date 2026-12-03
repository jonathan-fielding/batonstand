import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Usage in the packaged debug build, with a recorded Claude session: a usage limit holds the
 * chat's messages until it carries on, and turns show their tokens and cost.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-usage-limit.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-limits-')))
const userData = join(fixtures, 'user-data')

const launch = async () => {
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'loom')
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
  git('commit', '--quiet', '--allow-empty', '-m', 'x')
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  await page.locator('[data-repo="loom"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await openWorkspace()
  // A workspace just made shows its log until a tab is chosen.
  await page.locator('[role="tab"][data-chat]').click()
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')
const messages = () => transcript().getByTestId('user-message').allTextContents()
const banner = () => page.getByRole('region', { name: 'Usage limit' })
const queued = () =>
  page.getByRole('region', { name: 'Queued messages' }).getByTestId('queued-message')

async function send(text: string) {
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

describe('a usage limit, end to end in the packaged app', () => {
  it('holds messages, then carries on and shows what the turns used', async () => {
    await send('Tidy the loom')
    await banner().getByText('You’ve reached your 5-hour Claude usage limit').waitFor()
    await send('Then thread it')
    await expect.poll(() => queued().allTextContents()).toEqual(['Then thread it'])
    await banner().getByRole('button', { name: 'Resume when it resets' }).click()
    await banner().getByText('Claude carries on at').waitFor()

    await banner().getByRole('button', { name: 'Try now' }).click()
    await expect
      .poll(messages)
      .toEqual(['Tidy the loom', 'Continue where you left off.', 'Then thread it'])
    await banner().waitFor({ state: 'detached' })
    await expect.poll(() => transcript().getByTestId('turn-usage').count()).toBe(2)
    expect(await transcript().getByTestId('turn-usage').last().textContent()).toBe(
      '49.4k tokens in · 600 out · $0.08',
    )
    expect(await page.getByTestId('context-usage').textContent()).toBe('Context 50k of 200k (25%)')
    expect(await page.getByTestId('chat-cost').textContent()).toBe('Chat cost $0.20')
  }, 60_000)
})
