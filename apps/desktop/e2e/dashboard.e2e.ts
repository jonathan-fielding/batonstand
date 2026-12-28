import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/** In the packaged debug build: the Dashboard lists what the sidebar does. */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-dashboard-')))
const userData = join(fixtures, 'user-data')

const dashboard = () => page.getByRole('region', { name: 'Dashboard' })
// Workspaces are told apart by id: two repositories can each have one of the same name.
const ids = (rows: Locator) =>
  rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-id') ?? ''))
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

  it('shows an archived workspace as canceled', async () => {
    const [id = ''] = await sorted(sidebarIds())
    const row = page.locator('li[data-workspace]', { has: page.locator(`button[data-id="${id}"]`) })
    await row.getByRole('button', { name: /^Archive / }).click({ force: true })
    await expect.poll(() => column('canceled'), { timeout: 20_000 }).toEqual([id])
  })
})
