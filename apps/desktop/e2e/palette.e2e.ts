import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * The command palette (⌘K), workspace search and quick open (⌘P) in the packaged debug build.
 * Search in files has its own tests.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-palette-')))
const userData = join(fixtures, 'user-data')
const repo = join(fixtures, 'loom')

const row = () => page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]')
const dialog = () => page.getByTestId('command-palette-dialog')
const quickOpen = () => page.getByTestId('quick-open-dialog')
const input = () => page.locator('dialog [cmdk-input]')
const items = () => page.locator('dialog [cmdk-item]').allTextContents()
const headings = () => page.locator('dialog [cmdk-group-heading]').allTextContents()
const selectedItem = () => page.locator('dialog [cmdk-item][data-selected="true"]')
const openDialogs = () => page.locator('dialog[open]').count()
const tab = (name: string) => dialog().getByRole('tab', { name, exact: true })
const sidebarWidth = async () =>
  (await page.locator('[data-testid="sidebar"]').boundingBox())?.width ?? 0
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })

const palette = async (query = '') => {
  await app.clickMenuItem('command-palette')
  await dialog().waitFor()
  if (query) await input().fill(query)
}
/** Runs the palette's command of that name. */
const run = async (query: string, label: string) => {
  await palette(query)
  await expect.poll(() => selectedItem().textContent()).toContain(label)
  await page.keyboard.press('Enter')
}

beforeAll(async () => {
  mkdirSync(userData)
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), content)
  }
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
  write('README.md', '# Loom\n')
  write(
    'src/weaving/shuttle.ts',
    Array.from({ length: 300 }, (_, n) => `export const thread${n + 1} = ${n + 1}`).join('\n'),
  )
  write('src/weaving/warp.ts', 'export const warp = true\n')
  write('assets/knot.bin', '\u0000\u0001\u0002')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'x')
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  await row().waitFor({ timeout: 20_000 })
  await row().click()
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('the command palette, end to end in the packaged app', () => {
  it('opens from the sidebar and the menu, and closes with Esc or its own shortcut', async () => {
    await page.getByRole('button', { name: /^Search\s*⌘K$/ }).click()
    await dialog().waitFor()
    await expect.poll(headings).toContain('Workspace actions')
    expect(await headings()).toEqual([
      'Workspace actions',
      'Actions',
      'Navigation',
      'Settings',
      'Open in',
    ])
    expect(await input().getAttribute('placeholder')).toBe('Type a command or search...')
    await shot('palette')
    await page.keyboard.press('Escape')
    await expect.poll(openDialogs).toBe(0)
    await palette()
    await app.clickMenuItem('command-palette')
    await expect.poll(openDialogs).toBe(0)
  })

  it('cycles its tabs with Tab and ⇧Tab', async () => {
    await palette()
    for (const [key, name, placeholder] of [
      ['Tab', 'Workspaces', 'Search workspaces...'],
      ['Tab', 'Actions', 'Search actions...'],
      ['Tab', 'Settings', 'Search settings...'],
      ['Tab', 'All', 'Type a command or search...'],
      ['Shift+Tab', 'Settings', 'Search settings...'],
    ] as const) {
      await page.keyboard.press(key)
      await expect.poll(() => tab(name).getAttribute('aria-selected')).toBe('true')
      expect(await input().getAttribute('placeholder')).toBe(placeholder)
    }
    await page.keyboard.press('Escape')
  })

  it('filters by what’s typed and runs the chosen command', async () => {
    await palette('sidebar')
    await expect.poll(headings).toEqual(expect.arrayContaining(['Actions']))
    expect((await headings())[0]).toBe('Actions')
    await input().fill('qqqqqq')
    await expect.poll(() => dialog().textContent()).toContain('No results')
    await page.keyboard.press('Escape')

    await run('toggle left sidebar', 'Toggle left sidebar')
    await expect.poll(openDialogs).toBe(0)
    await expect.poll(sidebarWidth).toBe(0)
    await run('toggle left sidebar', 'Toggle left sidebar')
    await expect.poll(sidebarWidth).toBeGreaterThan(0)

    await run('git settings', 'Git settings')
    await page.getByRole('heading', { name: 'Git', level: 1 }).waitFor()
    await row().click()
  })

  it('moves the workspace to a section from a page of its own', async () => {
    await run('create section', 'Create section')
    await page.getByLabel('Section name').fill('Later')
    await page.keyboard.press('Enter')
    await page.locator('[data-section="Later"]').waitFor()

    await run('move to section', 'Move to section')
    await expect.poll(items).toEqual(['Later'])
    // Esc goes back to the commands.
    await page.keyboard.press('Escape')
    await expect.poll(headings).toContain('Workspace actions')
    await input().fill('move to section')
    await expect.poll(() => selectedItem().textContent()).toContain('Move to section')
    await page.keyboard.press('Enter')
    await expect.poll(items).toEqual(['Later'])
    await page.keyboard.press('Enter')
    await expect.poll(openDialogs).toBe(0)
    await page.locator('[data-section="Later"] button[data-row]').waitFor()
    await run('move to section', 'Move to section')
    await input().fill('remove')
    await expect.poll(() => selectedItem().textContent()).toBe('Remove from section')
    await page.keyboard.press('Enter')
    await row().waitFor()
  })

  it('finds workspaces by the words in them, highlighting them', async () => {
    const name = (await page.locator('header h1, section h1').first().textContent())?.trim() ?? ''
    await palette()
    await tab('Workspaces').click()
    await expect.poll(items).toHaveLength(1)
    await input().fill(`${name.slice(0, 3)} loom`)
    await expect.poll(items).toHaveLength(1)
    await expect
      .poll(() => dialog().locator('[data-field="repository"] mark').allTextContents())
      .toEqual(['loom'])
    await shot('palette-workspaces')
    await input().fill(`${name} nowhere`)
    await expect.poll(() => dialog().textContent()).toContain('No matching workspaces')
    await input().fill('loom')
    await expect.poll(items).toHaveLength(1)
    await app.clickMenuItem('command-palette')
    await expect.poll(openDialogs).toBe(0)
  })
})

describe('quick open and the file tab', () => {
  it('opens a file by some of its path', async () => {
    await app.clickMenuItem('quick-open')
    await quickOpen().waitFor()
    await expect.poll(items).toContain('README.md')
    // The first is selected, and the arrows move from it.
    const first = (await items())[0]
    await expect.poll(() => selectedItem().textContent()).toBe(first)
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => selectedItem().textContent()).toBe((await items())[1])
    await input().fill('weshut')
    await expect.poll(() => selectedItem().textContent()).toBe('shuttle.tssrc/weaving')
    await shot('quick-open')
    await page.keyboard.press('Enter')
    await expect.poll(openDialogs).toBe(0)
    const fileTab = page.getByRole('tab', { name: 'shuttle.ts' })
    await expect.poll(() => fileTab.getAttribute('aria-selected')).toBe('true')
    const text = page.getByTestId('file-text')
    await expect.poll(() => text.locator('[data-line="1"]').textContent()).toContain('thread1 = 1')
    // Coloured once the grammar has loaded.
    await expect
      .poll(() => text.locator('[data-line="1"] span[style*="color"]').count())
      .toBeGreaterThan(1)
    await shot('file-tab')
  })

  it('opens the first result when ↵ comes before the results', async () => {
    await app.clickMenuItem('quick-open')
    await quickOpen().waitFor()
    await input().fill('warp')
    await page.keyboard.press('Enter')
    await expect.poll(openDialogs).toBe(0)
    await page.getByRole('region', { name: 'File src/weaving/warp.ts' }).waitFor()
  })

  it('says when a file isn’t text, and follows changes to one that is', async () => {
    await app.clickMenuItem('quick-open')
    await input().fill('knot')
    await page.keyboard.press('Enter')
    await page.getByText('This file isn’t text').waitFor()
    await app.clickMenuItem('quick-open')
    await input().fill('readme')
    await page.keyboard.press('Enter')
    // Markdown opens drawn.
    const text = page.getByTestId('file-preview')
    await expect.poll(() => text.textContent()).toContain('Loom')
    const directory = await page.evaluate(async () => {
      const listed = await window.api.invoke('workspaces.list', {})
      return listed.ok ? (listed.value.workspaces[0]?.directoryPath ?? '') : ''
    })
    writeFileSync(join(directory, 'README.md'), '# Loom, rethreaded\n')
    await expect.poll(() => text.textContent(), { timeout: 15_000 }).toContain('rethreaded')
  })

  it('takes its turn among the tabs, and ⌘W closes it', async () => {
    const fileTab = page.getByRole('tab', { name: 'README.md' })
    await app.clickMenuItem('next-tab')
    await expect.poll(() => fileTab.getAttribute('aria-selected')).toBe('false')
    await app.clickMenuItem('previous-tab')
    await expect.poll(() => fileTab.getAttribute('aria-selected')).toBe('true')
    await app.clickMenuItem('close-tab')
    await expect.poll(() => fileTab.count()).toBe(0)
  })

  it('searches only where there’s a workspace', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByRole('heading', { level: 1 }).waitFor()
    await app.clickMenuItem('quick-open')
    // Nothing to wait for, and the next menu click mustn't overtake this one.
    await page.waitForTimeout(500)
    expect(await openDialogs()).toBe(0)
    await palette()
    await expect.poll(headings).not.toContain('Workspace actions')
    expect(await openDialogs()).toBe(1)
    // Back to the workspace from the palette's recent ones.
    await page.keyboard.press('Enter')
    await expect.poll(openDialogs).toBe(0)
    await page.getByTestId('workspace-status').waitFor()
  })
})
