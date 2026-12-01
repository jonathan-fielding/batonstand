import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/** Search in files (⇧⌘F) in the packaged debug build, with the ripgrep it bundles. */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-grep-')))
const userData = join(fixtures, 'user-data')
const repo = join(fixtures, 'loom')

const dialog = () => page.getByTestId('search-files-dialog')
const input = () => dialog().locator('[cmdk-input]')
const lines = () => dialog().locator('[cmdk-item]').allTextContents()
const files = () => dialog().locator('[cmdk-group-heading]').allTextContents()
const summary = () => dialog().getByRole('status').textContent()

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
  write('.gitignore', '*.log\n')
  write(
    'src/shuttle.ts',
    Array.from({ length: 300 }, (_, n) => (n === 249 ? '  // the Needle' : `// ${n + 1}`)).join(
      '\n',
    ),
  )
  write('src/warp.ts', 'export const needle = true\n')
  git('add', '-A')
  git('commit', '--quiet', '-m', 'x')
  write('noise.log', 'needle\n')
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  const row = page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]')
  await row.waitFor({ timeout: 20_000 })
  await row.click()
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('search in files, end to end in the packaged app', () => {
  it('finds lines by file, with the matches marked', async () => {
    await app.clickMenuItem('search-files')
    await dialog().waitFor()
    await input().fill('needle')
    await expect.poll(summary).toBe('2 lines in 2 files')
    expect(await files()).toEqual(['src/shuttle.ts', 'src/warp.ts'])
    expect(await lines()).toEqual(['250// the Needle', '1export const needle = true'])
    expect(await dialog().locator('mark').allTextContents()).toEqual(['Needle', 'needle'])
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'search-files.png'),
    })
  })

  it('narrows with its switches, and says what’s wrong with an expression', async () => {
    await dialog().getByRole('button', { name: 'Match case' }).click()
    await expect.poll(summary).toBe('1 line in 1 file')
    await dialog().getByRole('button', { name: 'Match case' }).click()
    await dialog().getByRole('button', { name: 'Use a regular expression' }).click()
    await input().fill('need(')
    await expect.poll(() => dialog().getByRole('alert').textContent()).toContain('unclosed group')
    await input().fill('the n.+le$')
    await expect.poll(summary).toBe('1 line in 1 file')
  })

  it('opens the file at the line, and remembers the search', async () => {
    await page.keyboard.press('Enter')
    await expect.poll(() => page.locator('dialog[open]').count()).toBe(0)
    const marked = page.locator('[data-testid="file-text"] [aria-current="true"]')
    await expect.poll(() => marked.getAttribute('data-line')).toBe('250')
    await expect
      .poll(() =>
        marked.evaluate((line) => {
          const box = line.getBoundingClientRect()
          const view = line.closest('[data-testid="file-text"]')?.getBoundingClientRect()
          return view !== undefined && box.top >= view.top && box.bottom <= view.bottom
        }),
      )
      .toBe(true)
    await app.clickMenuItem('search-files')
    await expect.poll(() => input().inputValue()).toBe('the n.+le$')
    await page.keyboard.press('Escape')
  })
})
