import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: ⌘N → type → send creates a workspace, and the
 * agent starts once setup finishes (the message waits in the queue while the script runs).
 * Also: the placeholder branch is renamed after the first message, the workspace with it,
 * and a taken name gets a suffix. (Test builds name from the message's first words instead of asking Claude.)
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-new-workspace-')))

beforeAll(async () => {
  const repo = join(fixtures, 'shop')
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
  git('branch', 'release')
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.waitForSelector('[data-repo="shop"]')
  // A slow setup script, so the first message has to wait for it.
  await page.locator('[data-repo="shop"] > div > button:not([aria-expanded])').first().click()
  await page.getByLabel('Setup script').fill('sleep 3\necho ready')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved').waitFor()
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const dialog = () => page.getByRole('dialog', { name: 'New workspace' })
/**
 * Runs one named step; if it fails, says which, with what the page showed (CI keeps no
 * screenshots).
 */
async function step(name: string, run: () => Promise<void>) {
  try {
    await run()
  } catch (error) {
    const state = await page
      .evaluate(() => {
        const dialog = document.querySelector('dialog')
        const active = document.activeElement
        return JSON.stringify({
          dialogOpen: dialog?.open,
          focus: active ? `${active.tagName}.${active.className}`.slice(0, 120) : null,
          dialog: dialog?.outerHTML.slice(0, 1500),
        })
      })
      .catch((e: unknown) => `couldn't read the page: ${String(e)}`)
    throw new Error(`Step "${name}" failed: ${String(error)}\nPage: ${state}`)
  }
}

/** "<branch> from <target> · <path>" under the open workspace's name. */
const header = async () =>
  (await page
    .getByRole('region', { name: /^Workspace / })
    .locator('header p')
    .textContent()) ?? ''

describe('the New workspace dialog, end to end in the packaged app', () => {
  it('lists the repository and its branches, and Esc closes it', async () => {
    await step('open the dialog', async () => {
      await app.clickMenuItem('new-workspace')
      await dialog().waitFor({ timeout: 5_000 })
    })
    await step('show the repository', async () => {
      expect(await dialog().getByLabel('Repository').inputValue({ timeout: 5_000 })).not.toBe('')
    })
    await step('list the branches', async () => {
      await expect
        .poll(
          () =>
            dialog()
              .getByLabel('Target branch')
              .locator('option')
              .evaluateAll((options) => options.map((o) => o.textContent)),
          { timeout: 5_000 },
        )
        .toEqual(expect.arrayContaining(['main', 'release']))
      expect(await dialog().getByLabel('Target branch').inputValue({ timeout: 5_000 })).toBe('main')
    })
    await step('close on Esc', async () => {
      await page.keyboard.press('Escape')
      await dialog().waitFor({ state: 'hidden', timeout: 5_000 })
    })
  })

  it('stays open when it’s opened again before it has finished closing', async () => {
    await app.clickMenuItem('new-workspace')
    await dialog().waitFor({ timeout: 5_000 })
    // Closed and shown again at once, so the first closing is announced while it's open.
    await dialog().evaluate(async (element: HTMLDialogElement) => {
      const announced = new Promise((resolve) =>
        element.addEventListener('close', resolve, { once: true }),
      )
      element.close()
      element.showModal()
      await announced
    })
    // Long enough for the window to have shut it, were it going to.
    await page.waitForTimeout(500)
    expect(await dialog().isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await dialog().waitFor({ state: 'hidden', timeout: 5_000 })
  })

  it('⌘N → type → send creates a workspace; the agent starts once setup finishes', async () => {
    await step('open the dialog again', async () => {
      await app.clickMenuItem('new-workspace')
      await dialog().waitFor({ timeout: 5_000 })
    })
    await step('type into the focused message box and send', async () => {
      // The composer has focus as the dialog opens.
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')), {
          timeout: 5_000,
        })
        .toBe('Message')
      await dialog().getByRole('button', { name: 'Model and effort' }).click()
      await page.getByRole('menuitemradio', { name: 'Haiku 5.5', exact: true }).click()
      await dialog().getByRole('textbox', { name: 'Message' }).click()
      await page.keyboard.type('Add a checkout page')
      await page.keyboard.press('Enter')
      await dialog().waitFor({ state: 'hidden', timeout: 10_000 })
    })

    const region = page.getByRole('region', { name: /^Workspace / })
    await region.waitFor()
    expect(await page.locator('li[data-workspace]').count()).toBe(1)
    await page.locator('[role="tab"][data-chat]').first().click()
    // Setup is still running: the message waits in the queue.
    const queued = page.getByRole('region', { name: 'Queued messages' })
    await step('show the message queued during setup', async () => {
      await queued.waitFor({ timeout: 5_000 })
      expect(await queued.getByTestId('queued-message').textContent()).toBe('Add a checkout page')
      expect(await queued.getByText('Queued: sends when the workspace is ready').count()).toBe(1)
      expect(await page.getByTestId('user-message').count()).toBe(0)
    })

    // Setup finishes, the message is sent, and the agent's turn runs to the end.
    const message = page.getByTestId('user-message')
    await page.getByTestId('turn-meta').waitFor({ timeout: 30_000 })
    expect(await message.textContent()).toContain('Add a checkout page')
    expect(await message.count()).toBe(1)
    expect(await queued.count()).toBe(0)
    // The chat keeps the dialog's choice.
    expect(await page.getByRole('button', { name: 'Model and effort' }).textContent()).toContain(
      'Haiku 5.5',
    )

    // The branch and the chat are named after the message.
    await expect.poll(() => header(), { timeout: 10_000 }).toMatch(/^add-a-checkout-page from main/)
    // The workspace goes by the new name too.
    await expect.poll(() => region.locator('h1').textContent()).toBe('add-a-checkout-page')
    await expect
      .poll(() => page.getByTestId('session-title').textContent())
      .toBe('Add a checkout page')
  })

  it('gives a branch name that is taken a suffix', async () => {
    const first = await page.locator('li[data-workspace]').first().getAttribute('data-workspace')
    await step('create a second workspace with the same words', async () => {
      await app.clickMenuItem('new-workspace')
      await dialog().waitFor({ timeout: 5_000 })
      await dialog().getByRole('textbox', { name: 'Message' }).click({ timeout: 5_000 })
      await page.keyboard.type('Add a checkout page, again')
      await page.keyboard.press('Enter')
      await dialog().waitFor({ state: 'hidden', timeout: 10_000 })
    })
    await expect.poll(() => page.locator('li[data-workspace]').count()).toBe(2)
    const region = page.getByRole('region', { name: /^Workspace / })
    await expect.poll(() => region.locator('h1').textContent()).not.toBe(first)
    await expect
      .poll(() => header(), { timeout: 30_000 })
      .toMatch(/^add-a-checkout-page-2 from main/)
  })

  it('starts from the model set for new chats, and the chat keeps it once sent', async () => {
    await step('set the model for new chats', async () => {
      await app.clickMenuItem('open-settings')
      const settings = page.getByRole('navigation', { name: 'Settings' })
      await settings.getByRole('button', { name: 'Chat', exact: true }).click({ timeout: 5_000 })
      await page.getByLabel('Model for new chats').selectOption('claude:claude-sonnet-5-5')
    })
    const picker = () => dialog().getByRole('button', { name: 'Model and effort' }).textContent()
    await step('the dialog starts with it, not with what was picked before', async () => {
      await app.clickMenuItem('new-workspace')
      await dialog().waitFor({ timeout: 5_000 })
      await expect.poll(picker).toBe('Sonnet 5.5')
      await page.keyboard.press('Escape')
      await dialog().waitFor({ state: 'hidden', timeout: 5_000 })
    })
    await step('a workspace made without a message keeps it after the first', async () => {
      await page.getByRole('button', { name: 'New workspace in shop' }).click()
      await expect.poll(() => page.locator('li[data-workspace]').count()).toBe(3)
      const chosen = page.getByRole('button', { name: 'Model and effort' })
      await expect.poll(() => chosen.textContent()).toBe('Sonnet 5.5')
      await page.getByText('What should Claude work on?').waitFor({ timeout: 30_000 })
      await page.getByRole('textbox', { name: 'Message' }).click()
      await page.keyboard.type('Hello')
      await page.keyboard.press('Enter')
      await page.getByTestId('turn-meta').waitFor({ timeout: 30_000 })
      expect(await chosen.textContent()).toBe('Sonnet 5.5')
    })
  })
})
