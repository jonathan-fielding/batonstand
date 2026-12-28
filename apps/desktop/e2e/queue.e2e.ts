import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: messages queue while the workspace is set up and
 * while a turn runs; they can be edited, reordered and cancelled; ⌘↵ steers into the running
 * turn; the queue then sends one message per turn, in order. Setup waits for a gate file, so
 * the test decides when the agent starts.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-queue-')))
const gate = join(fixtures, 'gate')

beforeAll(async () => {
  const repo = join(fixtures, 'cafe')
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
  await page.waitForSelector('[data-repo="cafe"]')
  await page.locator('[data-repo="cafe"] > div > button:not([aria-expanded])').first().click()
  await page
    .getByLabel('Setup script')
    .fill(`while [ ! -f '${gate}' ]; do sleep 0.2; done\necho ready`)
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved').waitFor()
}, 30_000)

afterAll(async () => {
  writeFileSync(gate, '')
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const queued = () => page.getByRole('region', { name: 'Queued messages' })
const queue = () => queued().getByTestId('queued-message').allTextContents()
const item = (text: string) =>
  queued().locator('li', {
    has: page.getByTestId('queued-message').getByText(text, { exact: true }),
  })
const editor = () =>
  page.getByRole('region', { name: /^Workspace / }).getByRole('textbox', { name: 'Message' })
const transcript = () => page.getByTestId('transcript')
const sent = () => transcript().getByTestId('user-message').allTextContents()

async function type(message: string, keys = 'Enter') {
  await editor().click()
  await page.keyboard.type(message)
  await page.keyboard.press(keys)
}

describe('queue and steer, end to end in the packaged app', () => {
  it('queues during setup; edits, reorders and cancels; steers; drains in order', async () => {
    // A workspace whose first message waits for setup.
    await app.clickMenuItem('new-workspace')
    const dialog = page.getByRole('dialog', { name: 'New workspace' })
    await dialog.waitFor()
    await dialog.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('first')
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    await queued().waitFor()
    expect(await queued().getByText('Queued: sends when the workspace is ready').count()).toBe(1)

    // More messages join the queue while setup runs.
    for (const message of ['b', 'c', 'd']) await type(message)
    await expect.poll(queue).toEqual(['first', 'b', 'c', 'd'])

    await item('d').getByRole('button', { name: 'Move up' }).click()
    await expect.poll(queue).toEqual(['first', 'b', 'd', 'c'])
    await item('b').getByRole('button', { name: 'Edit' }).click()
    const edit = queued().getByRole('textbox', { name: 'Edit queued message' })
    await edit.fill('b edited')
    await edit.press('Enter')
    await expect.poll(queue).toEqual(['first', 'b edited', 'd', 'c'])
    await item('c').getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(queue).toEqual(['first', 'b edited', 'd'])
    // Dragging moves a message to where it's dropped, down or up.
    await item('b edited').dragTo(item('d'))
    await expect.poll(queue).toEqual(['first', 'd', 'b edited'])
    await item('b edited').dragTo(item('d'))
    await expect.poll(queue).toEqual(['first', 'b edited', 'd'])
    expect(await sent()).toEqual([])

    // A paused queue stays put when setup ends.
    await queued().getByRole('button', { name: 'Pause queue' }).click()
    await queued().getByText('Queue paused: nothing is sent until you resume it').waitFor()
    await page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'queue.png') })

    // Setup ends, but nothing is sent until the queue is resumed. Then the first message
    // starts a turn and the rest wait for it.
    writeFileSync(gate, '')
    await page.locator('li[data-workspace][data-state="ready"]').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(500)
    expect(await sent()).toEqual([])
    await queued().getByRole('button', { name: 'Resume queue' }).click()
    await expect.poll(sent, { timeout: 20_000 }).toEqual(['first'])
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('running')
    expect(await queue()).toEqual(['b edited', 'd'])

    // ⌘↵ steers into the running turn (↵ queues by default).
    await type('steer this', 'Meta+Enter')
    await expect.poll(sent).toEqual(['first', 'steer this'])
    expect(
      await transcript().locator('[data-testid="user-message"][data-steered="true"]').count(),
    ).toBe(1)
    expect(await queue()).toEqual(['b edited', 'd'])

    // One queued message per turn, in order, until the queue is empty.
    await expect.poll(sent, { timeout: 40_000 }).toEqual(['first', 'steer this', 'b edited', 'd'])
    await expect.poll(() => queued().count()).toBe(0)
    await expect
      .poll(() => transcript().getByTestId('turn-meta').count(), { timeout: 20_000 })
      .toBe(3)
  }, 90_000)
})
