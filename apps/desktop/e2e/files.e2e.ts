import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: the file tree under All files, the viewer, and edits
 * made outside the app showing soon after.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-files-')))
const userData = join(fixtures, 'user-data')
/** The workspace's checkout. */
let checkout = ''

const write = (root: string, path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const tab = (name: RegExp | string) =>
  page.getByRole('tablist', { name: 'Files shown' }).getByRole('tab', { name })
const tree = () => page.getByRole('tree', { name: 'Files' })
const item = (path: string) => tree().locator(`[role="treeitem"][data-path="${path}"]`)
const paths = () =>
  tree()
    .getByRole('treeitem')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-path') ?? ''))
const text = () => page.getByTestId('file-text')
const contents = async () =>
  (await text()
    .textContent({ timeout: 100 })
    .catch(() => '')) ?? ''
const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-path'))
const selected = (name: RegExp) => tab(name).getAttribute('aria-selected')
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })

/** How soon an outside change should show: about a second, with room for a slow virtual Mac. */
const SOON_MS = 3000

/** Makes a change outside the app, and says how long until the window shows it. */
async function shownAfter<T>(change: () => void, look: () => Promise<T>, expected: unknown) {
  const start = Date.now()
  change()
  await expect.poll(look, { timeout: 5000, interval: 25 }).toEqual(expected)
  return Date.now() - start
}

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
  write(repo, '.gitignore', 'build/\n*.log\n')
  write(repo, 'README.md', '# Atlas\n\nMaps of **everywhere**.\n')
  write(repo, 'src/maps/world.ts', 'export const world = 1\n')
  write(repo, 'src/index.ts', 'export * from "./maps/world"\n')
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
  write(checkout, 'build/out.js', 'built\n')
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('the file tree', () => {
  it('lists folders first, marks what git ignores, and opens folders as asked', async () => {
    await tab('All files').click()
    await expect.poll(paths).toEqual(['.context', 'build', 'src', '.gitignore', 'README.md'])
    expect(await item('build').getAttribute('data-ignored')).toBe('true')
    expect(await item('src').getAttribute('data-ignored')).toBeNull()
    await item('src').click()
    await item('src/maps').click()
    await expect
      .poll(paths)
      .toEqual([
        '.context',
        'build',
        'src',
        'src/maps',
        'src/maps/world.ts',
        'src/index.ts',
        '.gitignore',
        'README.md',
      ])
    await item('src/maps/world.ts').click()
    await expect.poll(contents).toContain('export const world = 1')
    await expect.poll(() => item('src/maps/world.ts').getAttribute('aria-selected')).toBe('true')
    await shot('files')
  })

  it('moves by keyboard', async () => {
    await item('src').focus()
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => item('src').getAttribute('aria-expanded')).toBe('false')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => item('src').getAttribute('aria-expanded')).toBe('true')
    // What was open inside is still open.
    await item('src/maps/world.ts').waitFor()
    await page.keyboard.press('ArrowRight')
    await expect.poll(focused).toBe('src/maps')
    await page.keyboard.press('ArrowDown')
    await expect.poll(focused).toBe('src/maps/world.ts')
    await page.keyboard.press('ArrowLeft')
    await expect.poll(focused).toBe('src/maps')
    await page.keyboard.press('End')
    await expect.poll(focused).toBe('README.md')
    await page.keyboard.press('Home')
    await expect.poll(focused).toBe('.context')
  })
})

describe('edits made outside the app', () => {
  it('show soon in the open file and the tree', async () => {
    // An ignored file changes nothing git counts, so All files stays.
    expect(
      await shownAfter(
        () => write(checkout, 'notes.log', 'x\n'),
        async () => (await paths()).includes('notes.log'),
        true,
      ),
    ).toBeLessThan(SOON_MS)
    expect(await selected(/All files/)).toBe('true')

    expect(
      await shownAfter(
        () => write(checkout, 'src/maps/world.ts', 'export const world = 2\n'),
        async () => (await contents()).includes('world = 2'),
        true,
      ),
    ).toBeLessThan(SOON_MS)
    // The workspace's first change: the panel goes to Changes.
    await expect.poll(() => selected(/Changes/)).toBe('true')
    await tab('All files').click()

    expect(
      await shownAfter(
        () => write(checkout, 'src/maps/sea.ts', 'export const sea = true\n'),
        async () => (await paths()).includes('src/maps/sea.ts'),
        true,
      ),
    ).toBeLessThan(SOON_MS)
    expect(
      await shownAfter(
        () => rmSync(join(checkout, 'src/maps/sea.ts')),
        async () => (await paths()).includes('src/maps/sea.ts'),
        false,
      ),
    ).toBeLessThan(SOON_MS)
    // Changes there already: All files stays.
    expect(await selected(/All files/)).toBe('true')
  })

  it('show while they keep coming', async () => {
    let writing = 0
    const timer = setInterval(
      () => appendFileSync(join(checkout, 'src/maps/world.ts'), `// ${++writing}\n`),
      100,
    )
    try {
      const start = Date.now()
      await expect.poll(contents, { timeout: 5000, interval: 25 }).toContain('// 1')
      expect(Date.now() - start).toBeLessThan(SOON_MS)
      // And again, without waiting for a pause.
      const seen = writing
      await expect.poll(contents, { timeout: 5000, interval: 25 }).toContain(`// ${seen + 1}`)
    } finally {
      clearInterval(timer)
    }
  })

  it('say when the open file is gone', async () => {
    rmSync(join(checkout, 'src/maps/world.ts'))
    await page
      .getByRole('alert')
      .filter({ hasText: 'src/maps/world.ts isn’t there any more.' })
      .waitFor({ timeout: 10_000 })
  })
})

describe('the viewer and the panel', () => {
  it('draws Markdown, with its source a click away', async () => {
    await item('README.md').click()
    const preview = page.getByTestId('file-preview')
    await preview.getByRole('heading', { name: 'Atlas' }).waitFor()
    expect(await preview.locator('strong').textContent()).toBe('everywhere')
    await shot('files-markdown')
    await page.getByRole('button', { name: 'Source', exact: true }).click()
    await expect.poll(contents).toContain('Maps of **everywhere**.')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await preview.waitFor()
  })

  it('goes to Changes for ⇧⌘D, and back to All files from the palette', async () => {
    await app.clickMenuItem('toggle-diff')
    await expect.poll(() => selected(/Changes/)).toBe('true')
    await page.getByRole('region', { name: /^Changes to / }).waitFor()
    await app.clickMenuItem('command-palette')
    await page.locator('dialog [cmdk-input]').fill('show all files')
    await expect
      .poll(() => page.locator('dialog [cmdk-item][data-selected="true"]').textContent())
      .toContain('Show all files')
    await page.keyboard.press('Enter')
    await expect.poll(() => selected(/All files/)).toBe('true')
    // The folders are as they were left.
    await item('src/maps').waitFor()
  })
})
