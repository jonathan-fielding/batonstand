import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMAND_SHORTCUTS, FIXED_SHORTCUTS, MENU_COMMANDS } from '@batonstand/protocol'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: every shortcut is listed in Settings and can be
 * changed there, the menu and the window's hints follow, and the new commands do their work.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-shortcuts-')))
const userData = join(fixtures, 'user-data')
const options = { userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } }

const heading = () => page.getByRole('heading', { level: 1 }).textContent()
const rows = () => page.locator('li[data-shortcut]')
const row = (id: string) => page.locator(`li[data-shortcut="${id}"]`)
const recorder = (title: string) => page.getByRole('button', { name: `Change shortcut: ${title}` })
const menu = async (id: string) => (await app.menuShortcuts())[id]
const workspaces = () => page.locator('button[data-row][data-id]')
const current = () =>
  page.locator('button[data-row][aria-current="true"]').getAttribute('data-id', { timeout: 1000 })
const idOf = (index: number) => workspaces().nth(index).getAttribute('data-id')
const width = async (testId: string) =>
  (
    await page
      .getByTestId(testId)
      .boundingBox()
      .catch(() => null)
  )?.width ?? 0
const openDialogs = () => page.locator('dialog[open]').count()
const editor = () =>
  page.getByRole('region', { name: /^Workspace / }).getByRole('textbox', { name: 'Message' })
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'metro')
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
  app = await launchApp(options)
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  for (const count of [1, 2]) {
    await page.locator('[data-repo="metro"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in metro' }).click()
    await page
      .locator('[data-repo="metro"] [data-state="ready"]')
      .nth(count - 1)
      .waitFor({ timeout: 20_000 })
  }
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('the keyboard shortcuts page', () => {
  it('lists every registered shortcut, as the menu has it', async () => {
    await app.clickMenuItem('shortcuts-help')
    await expect.poll(heading).toBe('Keyboard shortcuts')
    await expect.poll(() => rows().count()).toBe(MENU_COMMANDS.length + FIXED_SHORTCUTS.length)
    for (const id of MENU_COMMANDS) {
      expect(await row(id).textContent(), id).toContain(COMMAND_SHORTCUTS[id].title)
    }
    expect(await row('fixed').count()).toBe(FIXED_SHORTCUTS.length)
    const shortcuts = await app.menuShortcuts()
    for (const id of MENU_COMMANDS) expect(shortcuts[id], id).toBe(COMMAND_SHORTCUTS[id].keys)
    await shot('shortcuts')
  })

  it('searches by name or keys', async () => {
    const search = page.getByRole('searchbox', { name: 'Search shortcuts' })
    await search.fill('zen')
    await expect.poll(() => rows().first().getAttribute('data-shortcut')).toBe('zen-mode')
    expect(await rows().count()).toBeLessThan(5)
    await search.fill('⇧⌘D')
    await expect.poll(() => rows().first().getAttribute('data-shortcut')).toBe('toggle-diff')
    await search.fill('qqqqqq')
    await page.getByText('No shortcuts match.').waitFor()
    await search.fill('')
  })

  it('changes a shortcut, refusing one that’s taken, and the menu and hints follow', async () => {
    const palette = recorder('Command palette')
    await palette.click()
    await expect.poll(() => palette.textContent()).toBe('Type shortcut')
    await page.keyboard.press('Meta+p')
    await expect
      .poll(() => row('command-palette').getByRole('alert').textContent())
      .toBe('⌘P already does “Quick open file”.')
    await page.keyboard.press('j')
    await expect
      .poll(() => row('command-palette').getByRole('alert').textContent())
      .toBe('Use ⌘ or ⌃ with a key, or a function key.')
    await page.keyboard.press('Escape')
    await expect.poll(() => palette.textContent()).toBe('⌘K')
    expect(await row('command-palette').getByRole('alert').count()).toBe(0)

    await palette.click()
    await page.keyboard.press('Meta+Shift+J')
    await expect.poll(() => palette.textContent()).toBe('⇧⌘J')
    await expect.poll(() => menu('command-palette')).toBe('Shift+Cmd+J')
    await page.getByRole('button', { name: /^Search\s*⇧⌘J$/ }).waitFor()
    await shot('shortcuts-changed')
  })
})

describe('the new commands', () => {
  it('switches workspaces by number and in turn, and goes back and forward', async () => {
    const first = await idOf(0)
    const second = await idOf(1)
    await app.clickMenuItem('workspace-1')
    await expect.poll(current).toBe(first)
    await app.clickMenuItem('workspace-2')
    await expect.poll(current).toBe(second)
    await app.clickMenuItem('next-workspace')
    await expect.poll(current).toBe(first)
    await app.clickMenuItem('previous-workspace')
    await expect.poll(current).toBe(second)
    await app.clickMenuItem('navigate-back')
    await expect.poll(current).toBe(first)
    await app.clickMenuItem('navigate-forward')
    await expect.poll(current).toBe(second)
  })

  it('hides both sidebars in zen mode, and brings them back', async () => {
    await expect.poll(() => width('sidebar')).toBeGreaterThan(0)
    const panel = () => width('right-panel')
    await expect.poll(panel).toBeGreaterThan(0)
    await app.clickMenuItem('zen-mode')
    await expect.poll(() => width('sidebar')).toBe(0)
    await expect.poll(panel).toBe(0)
    await app.clickMenuItem('zen-mode')
    await expect.poll(() => width('sidebar')).toBeGreaterThan(0)
    await expect.poll(panel).toBeGreaterThan(0)
  })

  it('focuses the message box, and chooses the model and effort', async () => {
    await app.clickMenuItem('focus-chat')
    await expect.poll(() => editor().evaluate((el) => el === document.activeElement)).toBe(true)
    const picker = page.getByRole('button', { name: 'Model and effort' })
    const before = await picker.textContent()
    await app.clickMenuItem('cycle-effort')
    await expect.poll(() => picker.textContent()).not.toBe(before)
    await app.clickMenuItem('model-picker')
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('menu').count()).toBe(0)
  })

  it('says when there’s no pull request to act on', async () => {
    for (const [command, text] of [
      ['open-pull-request', 'No pull request is linked.'],
      ['merge-pull-request', 'There’s nothing ready to merge.'],
      ['fix-errors', 'No failing checks to fix.'],
    ] as const) {
      await app.clickMenuItem(command)
      await page.getByRole('status').filter({ hasText: text }).waitFor()
    }
    expect(await app.opened()).toEqual([])
  })

  it('stops Claude', async () => {
    await editor().click()
    await page.keyboard.type('first')
    await page.keyboard.press('Enter')
    const transcript = page.getByTestId('transcript')
    await expect.poll(() => transcript.getAttribute('data-status')).toBe('running')
    await app.clickMenuItem('stop-chat')
    await expect.poll(() => transcript.getAttribute('data-status')).not.toBe('running')
    await transcript.locator('li[data-kind="stopped"]').waitFor()
  })

  it('opens the new workspace dialog on what to start from', async () => {
    await app.clickMenuItem('new-workspace-from')
    await page.getByRole('dialog', { name: 'New workspace' }).waitFor()
    await page.getByRole('region', { name: 'Create from' }).waitFor()
    // Nothing moves behind a dialog.
    const shown = await current()
    await app.clickMenuItem('next-workspace')
    await page.waitForTimeout(500)
    expect(await current()).toBe(shown)
    expect(await openDialogs()).toBe(1)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect.poll(openDialogs).toBe(0)
  })
})

describe('after a restart', () => {
  it('keeps the user’s shortcut, and Reset brings back the usual one', async () => {
    await app.close()
    app = await launchApp(options)
    page = app.page
    await page.waitForSelector('nav[aria-label="Repositories"]')
    // The window sets the menu once the backend has started and told it the user's shortcuts.
    await expect.poll(() => menu('command-palette'), { timeout: 15_000 }).toBe('Shift+Cmd+J')
    await app.clickMenuItem('shortcuts-help')
    await page.getByRole('button', { name: 'Reset Command palette' }).click()
    await expect.poll(() => recorder('Command palette').textContent()).toBe('⌘K')
    await expect.poll(() => menu('command-palette')).toBe('Cmd+K')
    expect(await page.getByRole('button', { name: /^Reset / }).count()).toBe(0)
  })
})
