import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp, VISIBLE } from './app.ts'
import { canUseAccessibility, pressKey } from './menu.ts'

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-shell-')))

/**
 * Opens the workspace from its Dashboard card, where the window starts (the sidebar may be
 * hidden): a workspace's page has a right panel, which may be collapsed.
 */
async function openWorkspace() {
  await page.locator('section[aria-label="Dashboard"] li[data-card] button').first().click()
  await page.locator('[data-testid="right-panel"]').waitFor({ state: 'attached' })
  // The workspace's page lays out over a moment: a drag before then lands short. (A plain
  // loop: this runs in beforeAll too, where expect.poll can't.)
  for (let same = 0, last = -1, tries = 0; same < 3 && tries < 50; tries++) {
    const now = (await width('sidebar')) + (await width('right-panel'))
    same = now === last ? same + 1 : 0
    last = now
    await page.waitForTimeout(100)
  }
}

beforeAll(async () => {
  const repo = join(fixtures, 'atlas')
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
  writeFileSync(join(repo, 'README.md'), '# Atlas\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'x')
  app = await launchApp()
  page = app.page
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="atlas"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in atlas' }).click()
  await page
    .locator('[data-repo="atlas"] [data-state="ready"] button[data-row]')
    .waitFor({ timeout: 20_000 })
  await reload()
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const width = async (testId: string) =>
  (await page.locator(`[data-testid="${testId}"]`).boundingBox())?.width ?? 0

/** A width once it has stopped changing (layout can still be settling from the last step). */
async function settledWidth(testId: string) {
  let last = -1
  await expect
    .poll(async () => {
      const previous = last
      last = await width(testId)
      return last === previous
    })
    .toBe(true)
  return last
}

/** Drags a separator sideways by `dx` pixels with the mouse. */
async function drag(separator: string, dx: number) {
  const box = await page.locator(`[data-testid="${separator}"]`).boundingBox()
  if (!box) throw new Error(`${separator} not found`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y, { steps: 5 })
  await page.mouse.move(x + dx, y, { steps: 5 })
  await page.mouse.up()
}

/** Reloads the window, which opens on the Dashboard, and goes back to the workspace. */
const reload = async () => {
  await page.reload()
  await page.waitForSelector('[data-testid="sidebar"]', { state: 'attached' })
  await openWorkspace()
}

/** Waits for a width to settle near `expected`. */
async function expectWidth(testId: string, expected: number) {
  await expect.poll(() => width(testId), { timeout: 5_000 }).toBeCloseTo(expected, -1)
}

describe('window shell, end to end in the packaged app', () => {
  it('opens with a 256 px sidebar and the right panel at a third of the rest', async () => {
    await expectWidth('sidebar', 256)
    const content = await width('content')
    expect(await width('right-panel')).toBeCloseTo(content / 3, -1)
    expect(await page.locator('aside[aria-label="Sidebar"]').count()).toBe(1)
    expect(await page.locator('main').count()).toBe(1)
    // Every region fills the window's height.
    for (const region of ['sidebar', 'main-content', 'right-panel']) {
      const box = await page.locator(`[data-testid="${region}"]`).boundingBox()
      expect(box?.height).toBe(800)
    }
    expect(await page.locator('aside[aria-label="Right panel"]').count()).toBe(1)
  })

  it('makes the top 32 px of the sidebar a window drag region', async () => {
    const region = await page
      .locator('aside[aria-label="Sidebar"] > div')
      .first()
      .evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        appRegion: getComputedStyle(element).getPropertyValue('app-region'),
      }))
    expect(region).toEqual({ height: 32, appRegion: 'drag' })
  })

  it('resizes the sidebar by dragging, within its limits, and keeps the width', async () => {
    await drag('sidebar-separator', 100)
    await expectWidth('sidebar', 356)
    await reload()
    await expectWidth('sidebar', 356)

    await drag('sidebar-separator', 400)
    await expectWidth('sidebar', 480) // the maximum (40 % of 1280 would be 512)
    await page.setViewportSize({ width: 1000, height: 800 })
    await expectWidth('sidebar', 400) // never over 40 % of the window
    await page.setViewportSize({ width: 1280, height: 800 })
    // Let the panels lay out again before the next drag, or it can grab a stale separator.
    await expectWidth('sidebar', 480)

    // Dragged well past the minimum (to just inside the window's edge), it collapses.
    const separator = await page.locator('[data-testid="sidebar-separator"]').boundingBox()
    await drag('sidebar-separator', 5 - (separator?.x ?? 0))
    await expectWidth('sidebar', 0)
    await drag('sidebar-separator', 200)
    await expectWidth('sidebar', 200)
  })

  it('resizes the right panel by dragging, and keeps the layout', async () => {
    const before = await settledWidth('right-panel')
    await drag('right-panel-separator', -100)
    await expectWidth('right-panel', before + 100)
    await reload()
    await expectWidth('right-panel', before + 100)
  })

  it('View → Toggle Sidebar (⌘B) hides the sidebar and shows it at the same width', async () => {
    const before = await width('sidebar')
    await app.clickMenuItem('toggle-sidebar')
    await expectWidth('sidebar', 0)
    await reload()
    await expectWidth('sidebar', 0)
    await app.clickMenuItem('toggle-sidebar')
    await expectWidth('sidebar', before)
  })

  it('View → Toggle Right Panel (⌥⌘B) collapses the right panel and opens it again', async () => {
    const before = await width('right-panel')
    await app.clickMenuItem('toggle-right-panel')
    await expectWidth('right-panel', 0)
    await reload()
    await expectWidth('right-panel', 0)
    await app.clickMenuItem('toggle-right-panel')
    await expectWidth('right-panel', before)
  })

  it('has no right panel on the settings pages, and gives it back as it was', async () => {
    const before = await settledWidth('right-panel')
    const panel = page.locator('[data-testid="right-panel"]')
    // The sidebar's own item, which also marks that Settings is the page shown.
    const item = page.locator('aside[aria-label="Sidebar"] footer button', { hasText: 'Settings' })
    expect(await item.getAttribute('aria-current')).toBeNull()
    await app.clickMenuItem('open-settings')
    await expect.poll(() => item.getAttribute('aria-current')).toBe('page')
    // Every footer item stays on one line, at any width the sidebar can be.
    const heights = await page
      .locator('aside[aria-label="Sidebar"] footer button')
      .evaluateAll((all) => all.map((button) => button.getBoundingClientRect().height))
    expect(new Set(heights).size).toBe(1)
    await expect.poll(() => panel.count()).toBe(0)
    expect(await page.locator('[data-testid="right-panel-separator"]').count()).toBe(0)
    await expect.poll(async () => (await width('main-content')) - (await width('content'))).toBe(0)
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? app.userData, 'settings.png'),
    })
    // ⌥⌘B has nothing to hide there.
    await app.clickMenuItem('toggle-right-panel')
    // Back to a page that has one.
    await reload()
    await expectWidth('right-panel', before)
  })

  it('⌘B and ⌥⌘B work from the keyboard (real key presses)', async (context) => {
    if (!VISIBLE) {
      context.skip('real key presses need the app in front: run with BATON_E2E_VISIBLE=1')
    }
    if (!canUseAccessibility(app.pid)) {
      context.skip('this terminal has no Accessibility access, so it cannot type into the app')
    }
    const sidebar = await width('sidebar')
    const rightPanel = await width('right-panel')
    pressKey(app.pid, 'b', ['command'])
    await expectWidth('sidebar', 0)
    pressKey(app.pid, 'b', ['command'])
    await expectWidth('sidebar', sidebar)
    pressKey(app.pid, 'b', ['option', 'command'])
    await expectWidth('right-panel', 0)
    pressKey(app.pid, 'b', ['option', 'command'])
    await expectWidth('right-panel', rightPanel)
  })

  it('follows the system light or dark setting', async () => {
    const theme = () =>
      page.evaluate(() => ({
        appearance: document.documentElement.dataset.appearance,
        bg: getComputedStyle(document.body).backgroundColor,
        fg: getComputedStyle(document.body).color,
      }))
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(theme).toEqual({
      appearance: 'dark',
      bg: 'rgb(22, 23, 27)',
      fg: 'rgb(228, 229, 233)',
    })
    await page.emulateMedia({ colorScheme: 'light' })
    await expect.poll(theme).toEqual({
      appearance: 'light',
      bg: 'rgb(255, 255, 255)',
      fg: 'rgb(28, 29, 33)',
    })
  })
})
