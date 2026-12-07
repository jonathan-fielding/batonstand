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

  it('pins by dragging, and reorders pinned workspaces by dragging', async () => {
    const [first, second] = names as [string, string]
    const pinned = page.getByRole('list', { name: 'Pinned workspaces' })
    const order = () =>
      pinned
        .locator('li[data-workspace]')
        .evaluateAll((items) => items.map((i) => i.dataset.workspace))
    const pinnedRow = (name: string) => pinned.locator(`li[data-workspace="${name}"]`)

    await row(first).dragTo(pinned.getByTestId('drop-hint'))
    await expect.poll(order).toEqual([first])
    // Dropping on a row puts the dragged workspace before it.
    await row(second).dragTo(pinnedRow(first))
    await expect.poll(order).toEqual([second, first])
    await pinnedRow(first).dragTo(pinnedRow(second))
    await expect.poll(order).toEqual([first, second])
  })

  it('makes a section, moves a workspace in by drag and by menu, and deletes it', async () => {
    const third = names[2] ?? ''
    const fourth = names[3] ?? ''
    await page.getByRole('button', { name: 'New section' }).click()
    await page.getByRole('textbox', { name: 'New section name' }).fill('🐛 Bugs')
    await page.keyboard.press('Enter')
    const section = page.getByRole('list', { name: 'Workspaces in section Bugs' })
    await expect
      .poll(() => section.getByTestId('drop-hint').textContent())
      .toBe('Drag a workspace here')
    expect(await page.locator('[data-section="Bugs"]').textContent()).toContain('🐛')

    await row(third).dragTo(section)
    await expect.poll(() => section.locator('li[data-workspace]').count()).toBe(1)

    await row(fourth).locator('button[data-row]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move to section' }).click()
    await page.getByRole('menuitem', { name: '🐛 Bugs' }).click()
    await expect.poll(() => section.locator('li[data-workspace]').count()).toBe(2)
    await sidebarShot('sidebar-sections')

    // Deleting the section sends its workspaces back to the main list.
    await page.locator('[data-section="Bugs"]').hover()
    await page.getByRole('button', { name: 'Bugs options' }).click()
    await page.getByRole('menuitem', { name: 'Delete section' }).click()
    await expect.poll(() => page.locator('[data-section]').count()).toBe(0)
    expect(
      await page
        .getByRole('list', { name: 'Workspaces in web' })
        .locator('li[data-workspace]')
        .count(),
    ).toBe(3)
  })

  it('reorders the items under Home by dragging and by menu', async () => {
    const items = page.locator('aside[aria-label="Sidebar"] [data-nav]')
    const order = () => items.evaluateAll((all) => all.map((item) => item.getAttribute('data-nav')))
    const item = (id: string) => page.locator(`[data-nav="${id}"]`)
    await expect.poll(order).toEqual(['dashboard', 'artifacts'])

    await item('artifacts').dragTo(item('dashboard'), { targetPosition: { x: 20, y: 4 } })
    await expect.poll(order).toEqual(['artifacts', 'dashboard'])

    await item('artifacts').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move down' }).click()
    await expect.poll(order).toEqual(['dashboard', 'artifacts'])
  })

  it('groups by status from the view menu', async () => {
    await page.getByTestId('sidebar').getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Status' }).click()
    await page.keyboard.press('Escape')
    const unread = page.getByRole('list', { name: 'Workspaces: Unread' })
    const idle = page.getByRole('list', { name: 'Workspaces: Idle' })
    // Two of the three unpinned workspaces were never opened; the third (opened last) is idle.
    expect(await unread.locator('li[data-workspace]').count()).toBe(2)
    expect(await idle.locator('li[data-workspace]').count()).toBe(1)
  })

  it('switches to the Groups layout, groups a repository by drag, and switches back', async () => {
    const layout = async (name: 'Workspaces' | 'Groups') => {
      await app.clickMenuItem('open-settings')
      await page
        .getByRole('navigation', { name: 'Settings' })
        .getByRole('button', { name: 'Appearance' })
        .click()
      // The radio is visually hidden; its label is what's clicked.
      await page.locator('label', { has: page.getByRole('radio', { name }) }).click()
    }
    await layout('Groups')
    // Pinned and sections give way: every workspace is under its repository.
    await expect.poll(() => page.getByRole('region', { name: 'Pinned' }).count()).toBe(0)
    const web = page.getByRole('list', { name: 'Workspaces in web' })
    await expect.poll(() => web.locator('li[data-workspace]').count()).toBe(5)

    await page.getByRole('button', { name: 'New group' }).click()
    await page.getByRole('textbox', { name: 'New group name' }).fill('💼 Work')
    await page.keyboard.press('Enter')
    const group = page.getByRole('list', { name: 'Repositories in group Work' })
    await expect
      .poll(() => group.getByTestId('drop-hint').textContent())
      .toBe('Drag a repository here')
    expect(await page.locator('[data-group="Work"]').textContent()).toContain('💼')

    await page.locator('li[data-repo="web"]').dragTo(group)
    await expect.poll(() => group.locator('li[data-repo="web"]').count()).toBe(1)
    expect(await group.locator('li[data-workspace]').count()).toBe(5)
    await sidebarShot('sidebar-groups')

    // Out again by dragging it onto Other projects, even closed.
    const other = page.getByRole('region', { name: 'Other projects' })
    await other.getByRole('button', { name: 'Other projects' }).click()
    await page.locator('li[data-repo="web"]').dragTo(other)
    await expect.poll(() => group.locator('li[data-repo="web"]').count()).toBe(0)
    await other.getByRole('button', { name: 'Other projects' }).click()
    const ungrouped = page.getByRole('list', { name: 'Ungrouped repositories' })
    await expect.poll(() => ungrouped.locator('li[data-repo="web"]').count()).toBe(1)

    // And in and out from its menu.
    await page.locator('li[data-repo="web"] > div').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move to group' }).click()
    await page.getByRole('menuitem', { name: /Work/ }).click()
    await expect.poll(() => group.locator('li[data-repo="web"]').count()).toBe(1)
    await page.locator('li[data-repo="web"] > div').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Move to group' }).click()
    await page.getByRole('menuitem', { name: 'Remove from group' }).click()
    await expect.poll(() => ungrouped.locator('li[data-repo="web"]').count()).toBe(1)

    // The other layout is as it was.
    await layout('Workspaces')
    await expect
      .poll(() =>
        page.getByRole('list', { name: 'Pinned workspaces' }).locator('li[data-workspace]').count(),
      )
      .toBe(2)
  })
})
