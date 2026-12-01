import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Open in in the packaged debug build: the header button, its menu, the shortcuts
 * and the palette. The apps are stand-ins and nothing is started: what `open` would have been
 * asked is read back.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-open-in-')))
const userData = join(fixtures, 'user-data')
/** The workspace's checkout. */
let checkout = ''

const write = (root: string, path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const bundle = (name: string) => join(app.appsDir, `${name}.app`)
const install = (name: string) => mkdirSync(bundle(name))
const button = (name: string) => page.getByRole('button', { name: `Open in ${name}`, exact: true })
const chooser = () => page.getByRole('button', { name: 'Choose an app to open in' })
const menu = () => page.getByRole('menu')
const choices = () => menu().getByRole('menuitem').allTextContents()
const lastLaunched = async () => (await app.launched()).at(-1)
/** Waits for one more thing to be opened, and returns what `open` was asked. */
async function opened(act: () => Promise<unknown>): Promise<string[] | undefined> {
  const before = (await app.launched()).length
  await act()
  await expect.poll(async () => (await app.launched()).length).toBe(before + 1)
  return lastLaunched()
}
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })

beforeAll(async () => {
  mkdirSync(userData)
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
  write(repo, 'src/world.ts', 'export const world = 1\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'x')
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="atlas"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in atlas' }).click()
  const row = page.locator('[data-repo="atlas"] [data-state="ready"] button[data-row]')
  await row.waitFor({ timeout: 20_000 })
  await row.click()
  checkout = await page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? (listed.value.workspaces[0]?.directoryPath ?? '') : ''
  })
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('open in', () => {
  it('offers Finder until there’s more, and an editor first', async () => {
    await button('Finder').waitFor()
    install('Terminal')
    install('Visual Studio Code')
    // Opening the menu looks for apps again.
    await chooser().click()
    await expect.poll(choices).toEqual(['VS Code', 'Terminal', 'Finder'])
    await shot('open-in')
    await page.keyboard.press('Escape')
    await button('VS Code').waitFor()
    expect((await app.menuShortcuts())['open-in']).toBe('Cmd+O')
    expect((await app.menuShortcuts())['open-in-menu']).toBe('Shift+Cmd+O')
  })

  it('opens the workspace, and remembers what was chosen', async () => {
    expect(await opened(() => button('VS Code').click())).toEqual([
      '-a',
      bundle('Visual Studio Code'),
      checkout,
    ])
    await chooser().click()
    expect(await opened(() => menu().getByRole('menuitem', { name: 'Terminal' }).click())).toEqual([
      '-a',
      bundle('Terminal'),
      checkout,
    ])
    await button('Terminal').waitFor()
    expect(await opened(() => app.clickMenuItem('open-in'))).toEqual([
      '-a',
      bundle('Terminal'),
      checkout,
    ])
  })

  it('opens the file on screen, a terminal in its folder', async () => {
    await page
      .getByRole('tablist', { name: 'Files shown' })
      .getByRole('tab', { name: 'All files' })
      .click()
    const tree = page.getByRole('tree', { name: 'Files' })
    await tree.locator('[data-path="src"]').click()
    await tree.locator('[data-path="src/world.ts"]').click()
    await page.getByTestId('file-text').waitFor()
    expect(await opened(() => app.clickMenuItem('open-in'))).toEqual([
      '-a',
      bundle('Terminal'),
      join(checkout, 'src'),
    ])
    // ⇧⌘O's menu, worked by keyboard.
    await app.clickMenuItem('open-in-menu')
    await menu().getByText('Open world.ts in').waitFor()
    await page.keyboard.press('ArrowDown')
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.textContent))
      .toBe('VS Code')
    expect(await opened(() => page.keyboard.press('Enter'))).toEqual([
      '-a',
      bundle('Visual Studio Code'),
      join(checkout, 'src/world.ts'),
    ])
  })

  it('is in the command palette', async () => {
    await app.clickMenuItem('command-palette')
    const palette = page.getByTestId('command-palette-dialog')
    await palette.getByRole('combobox').fill('open in finder')
    await palette.getByRole('option', { name: 'Open in Finder' }).waitFor()
    // Finder shows the file where it is.
    expect(
      await opened(() => palette.getByRole('option', { name: 'Open in Finder' }).click()),
    ).toEqual(['-R', join(checkout, 'src/world.ts')])
    await button('Finder').waitFor()
  })

  it('says when the app has gone, and falls back to another', async () => {
    await chooser().click()
    await opened(() => menu().getByRole('menuitem', { name: 'VS Code' }).click())
    await button('VS Code').waitFor()
    rmdirSync(bundle('Visual Studio Code'))
    const before = (await app.launched()).length
    await button('VS Code').click()
    await page.getByRole('alert').filter({ hasText: 'That app isn’t installed.' }).waitFor()
    expect((await app.launched()).length).toBe(before)
    await chooser().click()
    await expect.poll(choices).toEqual(['Terminal', 'Finder'])
    await page.keyboard.press('Escape')
    expect(await opened(() => button('Finder').click())).toEqual([
      '-R',
      join(checkout, 'src/world.ts'),
    ])
    await expect.poll(() => page.getByRole('alert').count()).toBe(0)
  })
})
