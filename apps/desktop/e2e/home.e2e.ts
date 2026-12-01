import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/** In the packaged debug build: Home and the Dashboard list what the sidebar does. */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-home-')))
const userData = join(fixtures, 'user-data')

const home = () => page.getByRole('region', { name: 'Home' })
const dashboard = () => page.getByRole('region', { name: 'Dashboard' })
// Workspaces are told apart by id: two repositories can each have one of the same name.
const ids = (rows: Locator) =>
  rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-id') ?? ''))
const homeRows = () => ids(home().locator('li[data-home-row]'))
const homeNames = () =>
  home()
    .locator('li[data-home-row]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-home-row') ?? ''))
const sidebarIds = () => ids(page.locator('button[data-row][data-id]'))
const column = (status: string) =>
  ids(dashboard().locator(`[data-column="${status}"] li[data-card]`))
const columns = async () => {
  const found: Record<string, string[]> = {}
  for (const status of ['backlog', 'in-progress', 'in-review', 'done', 'canceled']) {
    found[status] = (await column(status)).sort()
  }
  return found
}
const sorted = async (found: Promise<string[]>) => (await found).sort()
/**
 * Chooses an item of the Status submenu, moving there as a hand would: across into the submenu,
 * then to the item. A jump, or a slant over the menu's other items, closes it.
 */
const choose = async (item: Locator) => {
  const from = await page.getByRole('menuitem', { name: 'Status' }).boundingBox()
  const to = await item.boundingBox()
  if (!from || !to) throw new Error('No such menu item')
  const [x, y] = [to.x + to.width / 2, to.y + to.height / 2]
  await page.mouse.move(x, from.y + from.height / 2, { steps: 10 })
  await page.mouse.move(x, y, { steps: 10 })
  await page.mouse.click(x, y)
}
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const workspaces = () =>
  page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? listed.value.workspaces : []
  })

beforeAll(async () => {
  mkdirSync(userData)
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  let made = 0
  for (const [name, count] of [
    ['harbour', 2],
    ['quarry', 1],
  ] as const) {
    const repo = join(fixtures, name)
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
    writeFileSync(join(repo, 'README.md'), 'one\ntwo\n')
    git('add', '-A')
    git('commit', '--quiet', '-m', 'x')
    await app.setPickedFolder(repo)
    await app.clickMenuItem('add-repository')
    await page.locator(`[data-repo="${name}"]`).waitFor()
    for (let i = 0; i < count; i++) {
      await page.locator(`[data-repo="${name}"] > div`).hover()
      await page.getByRole('button', { name: `New workspace in ${name}` }).click()
      await page
        .locator('li[data-workspace][data-state="ready"]')
        .nth(made++)
        .waitFor({ timeout: 20_000 })
    }
  }
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('Home', () => {
  it('lists the workspaces the sidebar does, with their changes', async () => {
    const [first] = await workspaces()
    writeFileSync(join(first?.directoryPath ?? '', 'README.md'), 'one\nthree\nfour\n')
    await app.clickMenuItem('open-home')
    await home().waitFor()
    await expect.poll(() => sorted(homeRows())).toEqual(await sorted(sidebarIds()))
    expect(await homeRows()).toHaveLength(3)
    const row = home().locator(`li[data-id="${first?.id}"]`)
    await expect
      .poll(() => row.locator('[data-field="lineChanges"]').textContent(), { timeout: 15_000 })
      .toMatch(/\+2.*1/)
    expect(await row.locator('[data-field="repository"]').textContent()).toBe('harbour')
    await shot('home')
  })

  it('searches, filters and says when nothing matches', async () => {
    const search = home().getByRole('searchbox', { name: 'Search workspaces' })
    await search.fill('quarry')
    await expect.poll(homeRows).toHaveLength(1)
    await expect
      .poll(() => home().locator('[data-field="repository"] mark').allTextContents())
      .toEqual(['quarry'])
    await search.fill('nothing like this')
    await home().getByText('No matching workspaces').waitFor()
    await home().getByRole('button', { name: 'Clear filters' }).click()
    await expect.poll(homeRows).toHaveLength(3)
    expect(await search.inputValue()).toBe('')

    await home().getByLabel('Filter by repository').selectOption({ label: 'harbour' })
    await expect.poll(homeRows).toHaveLength(2)
    await home().getByLabel('Show').selectOption('archived')
    await home().getByText('No matching workspaces').waitFor()
    await home().getByRole('button', { name: 'Clear filters' }).click()

    await home().getByLabel('Sort by').selectOption('name')
    await expect
      .poll(async () => String(await homeNames()))
      .toBe(String((await homeNames()).sort()))
  })

  it('shows the fields chosen', async () => {
    await home().getByRole('button', { name: 'Display' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Repository', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => home().locator('[data-field="repository"]').count()).toBe(0)
    await home().getByRole('button', { name: 'Display' }).click()
    await page.getByRole('menuitemcheckbox', { name: 'Repository', exact: true }).click()
    await page.keyboard.press('Escape')
  })

  it('opens a workspace, and Back returns', async () => {
    const [id] = await homeRows()
    const row = home().locator(`li[data-id="${id}"]`)
    const name = await row.getAttribute('data-home-row')
    await row.getByRole('button').first().click()
    await page.getByRole('region', { name: `Workspace ${name}` }).waitFor()
    await app.clickMenuItem('navigate-back')
    await home().waitFor()
  })
})

describe('the Dashboard', () => {
  const open = () => page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  const card = (id: string) => dashboard().locator(`li[data-id="${id}"]`)

  it('has every workspace in the column of its status', async () => {
    await open()
    await dashboard().waitFor()
    const all = await sorted(sidebarIds())
    await expect.poll(columns).toEqual({
      backlog: all,
      'in-progress': [],
      'in-review': [],
      done: [],
      canceled: [],
    })
    await dashboard().getByRole('tab', { name: 'quarry' }).click()
    await expect.poll(() => column('backlog')).toHaveLength(1)
    await dashboard().getByRole('tab', { name: 'All repositories' }).click()
  })

  it('moves a card by dragging, and by its menu, and keeps it', async () => {
    const [id = ''] = await sorted(sidebarIds())
    await card(id).dragTo(dashboard().locator('[data-column="in-review"]'))
    await expect.poll(() => column('in-review')).toEqual([id])
    await expect
      .poll(async () => (await workspaces()).find((w) => w.id === id)?.status)
      .toBe('in-review')
    await shot('dashboard')

    await card(id).getByRole('button').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Status' }).hover()
    await choose(page.getByRole('menuitemradio', { name: 'Done' }))
    await expect.poll(() => column('done')).toEqual([id])
    await card(id).getByRole('button').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Status' }).hover()
    await choose(page.getByRole('menuitem', { name: 'Automatic' }))
    await expect.poll(() => column('done')).toEqual([])
    await expect.poll(() => column('backlog')).toHaveLength(3)
  })

  it('shows an archived workspace as canceled, and Home offers to unarchive it', async () => {
    const [id = ''] = await sorted(sidebarIds())
    const row = page.locator('li[data-workspace]', { has: page.locator(`button[data-id="${id}"]`) })
    await row.getByRole('button', { name: /^Archive / }).click({ force: true })
    await expect.poll(() => column('canceled'), { timeout: 20_000 }).toEqual([id])
    await app.clickMenuItem('open-home')
    await home().getByLabel('Show').selectOption('archived')
    await expect.poll(homeRows).toEqual([id])
    await home()
      .getByRole('button', { name: /^Unarchive / })
      .click()
    // The archive may still be finishing, which unarchiving says; then it's tried again.
    const again = page.getByRole('button', { name: 'Try again' })
    await expect
      .poll(
        async () => {
          if (await again.isVisible()) await again.click()
          return home().getByText('No matching workspaces').count()
        },
        { timeout: 20_000, interval: 500 },
      )
      .toBe(1)
    await expect.poll(sidebarIds).toContain(id)
  })
})
