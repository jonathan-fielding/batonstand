import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: five workspaces running at once all show the
 * right status; then unread marks, pinning, sections and drag to reorder.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-sidebar-')))
const names: string[] = []

beforeAll(async () => {
  const repo = join(fixtures, 'web')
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
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  // The tests find workspaces by name, which a renamed branch would change.
  await page.evaluate(() =>
    window.api.invoke('settings.set', { key: 'git.autoRenameBranches', value: false }),
  )
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  for (let i = 0; i < 5; i++) {
    await page.locator('[data-repo="web"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in web' }).click()
    await waitFor(async () => (await rows().count()) === i + 1, 10_000)
  }
  await waitFor(
    async () => (await page.locator('li[data-workspace][data-state="ready"]').count()) === 5,
    30_000,
  )
  names.push(
    ...(await rows().evaluateAll((items) => items.map((item) => item.dataset.workspace ?? ''))),
  )
}, 90_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

/** Waits until `check` is true (expect.poll only works inside tests). */
async function waitFor(check: () => Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** A picture of the sidebar for a human to look at, in e2e/output/. */
const sidebarShot = async (name: string) =>
  page
    .locator('aside[aria-label="Sidebar"]')
    .screenshot({ path: join(import.meta.dirname, 'output', `${name}.png`) })

const rows = () => page.locator('li[data-workspace]')
const row = (name: string) => page.locator(`li[data-workspace="${name}"]`)
const statuses = () =>
  page
    .locator('li[data-workspace]')
    .evaluateAll((items) =>
      Object.fromEntries(items.map((item) => [item.dataset.workspace, item.dataset.status])),
    )
const countWith = async (status: string) =>
  Object.values(await statuses()).filter((s) => s === status).length

async function sendIn(name: string, message: string) {
  await row(name).locator('button[data-row]').click()
  await page.locator('[role="tab"][data-chat]').first().click()
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(message)
  await page.keyboard.press('Enter')
}

describe('the sidebar, end to end in the packaged app', () => {
  it('shows five workspaces working at once, then unread until opened', async () => {
    for (const name of names) await sendIn(name, `Work in ${name}`)
    // All five turns overlap (each replay takes a few seconds).
    await expect.poll(() => countWith('working'), { timeout: 10_000 }).toBe(5)
    for (const name of names) {
      expect(await row(name).getByRole('img', { name: 'Working' }).count()).toBe(1)
    }
    await sidebarShot('sidebar-working')

    // When they finish, the open one is read and the other four are unread.
    await expect.poll(() => countWith('working'), { timeout: 30_000 }).toBe(0)
    const open = names.at(-1) ?? ''
    await expect.poll(() => countWith('unread'), { timeout: 5_000 }).toBe(4)
    expect((await statuses())[open]).toBe('idle')
    expect(await row(open).getByTestId('time-ago').textContent()).toBe('just now')

    // Opening one clears its mark.
    await row(names[0] ?? '')
      .locator('button[data-row]')
      .click()
    await expect.poll(async () => (await statuses())[names[0] ?? '']).toBe('idle')
    expect(await countWith('unread')).toBe(3)
  })

  it('reorders the items above the repositories by dragging and by menu', async () => {
    const items = page.locator('aside[aria-label="Sidebar"] [data-nav]')
    const order = () => items.evaluateAll((all) => all.map((item) => item.getAttribute('data-nav')))
    const item = (id: string) => page.locator(`[data-nav="${id}"]`)
    await expect.poll(order).toEqual(['dashboard', 'repositories', 'artifacts'])

    await item('artifacts').dragTo(item('dashboard'), { targetPosition: { x: 20, y: 4 } })
    await expect.poll(order).toEqual(['artifacts', 'dashboard', 'repositories'])

    await item('artifacts').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move down' }).click()
    await expect.poll(order).toEqual(['dashboard', 'artifacts', 'repositories'])
  })

  it('groups by status from the view menu', async () => {
    await page.getByTestId('sidebar').getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Status' }).click()
    await page.keyboard.press('Escape')
    const unread = page.getByRole('list', { name: 'Workspaces: Unread' })
    const idle = page.getByRole('list', { name: 'Workspaces: Idle' })
    // Three were never opened; the two that were are idle.
    expect(await unread.locator('li[data-workspace]').count()).toBe(3)
    expect(await idle.locator('li[data-workspace]').count()).toBe(2)
  })

  it('groups by change from the view menu: each workspace on its own has a header', async () => {
    await page.getByTestId('sidebar').getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Change' }).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.locator('[data-change]').count()).toBe(5)
    expect(await page.locator('[data-change] li[data-workspace]').count()).toBe(5)
  })

  it('regroups from Settings → Appearance, the same choice as the view menu', async () => {
    // Grouped by change from the last test.
    expect(await page.locator('[data-change]').count()).toBe(5)
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Appearance', exact: true })
      .click()
    await page.getByLabel('Group workspaces by').selectOption('project')
    await expect.poll(() => page.locator('[data-change]').count()).toBe(0)
    await expect.poll(() => page.locator('[data-repo="web"]').count()).toBe(1)
    // And back, from the sidebar's own menu.
    await page.getByTestId('sidebar').getByRole('button', { name: 'View options' }).click()
    expect(
      await page.getByRole('menuitemradio', { name: 'Repository' }).getAttribute('aria-checked'),
    ).toBe('true')
    await page.keyboard.press('Escape')
  })
})
