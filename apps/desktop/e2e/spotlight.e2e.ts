import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/** Spotlight testing in the packaged debug build. */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-spotlight-')))
const userData = join(fixtures, 'user-data')
const repo = join(fixtures, 'loom')
/** The workspace's folder. */
let tree = ''

const git = (folder: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { encoding: 'utf8' },
  ).trim()
const read = (path: string) =>
  existsSync(join(repo, path)) ? readFileSync(join(repo, path), 'utf8') : undefined
const onBranch = () => git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')

const panel = () => page.getByRole('region', { name: 'Terminals' })
const log = () => panel().getByRole('log', { name: 'Spotlight log' })
const button = (name: string) => panel().getByRole('button', { name, exact: true })
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })

const row = () => page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]')

async function start() {
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}

async function openWorkspace() {
  await row().first().waitFor({ timeout: 20_000 })
  await row().first().click()
  await panel().getByRole('tab', { name: 'Spotlight' }).click()
}

const openSettings = async () => {
  await page.locator('[data-repo="loom"] > div > button:not([aria-expanded])').first().click()
  const settings = page.getByRole('region', { name: 'Repository loom' })
  await settings.waitFor()
  return settings
}

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(repo)
  git(repo, 'init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(repo, '.gitignore'), '.env\n')
  writeFileSync(join(repo, 'page.txt'), 'committed\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '--quiet', '-m', 'x')
  await start()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  await row().waitFor({ timeout: 20_000 })
  tree = git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .find((folder) => folder !== repo) as string
  // Work of the folder's own, which has to come back.
  writeFileSync(join(repo, 'page.txt'), 'mine, not committed\n')
  writeFileSync(join(repo, 'scratch.txt'), 'untracked\n')
  writeFileSync(join(repo, '.env'), 'SECRET=1\n')
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('spotlight testing, end to end in the packaged app', () => {
  it('is turned on for a repository in its settings', async () => {
    const settings = await openSettings()
    await settings.getByRole('checkbox', { name: 'Use spotlight testing' }).click()
    await settings.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => settings.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true)
    await shot('spotlight-setting')
  })

  it('takes Run’s place, and follows the workspace into the repository’s folder', async () => {
    await openWorkspace()
    await expect
      .poll(() => panel().textContent())
      .toContain('Sync your changes to the repository root.')
    await shot('spotlight-off')
    await button('Spotlight').click()
    await button('Stop').waitFor({ timeout: 20_000 })
    await expect.poll(() => read('page.txt')).toBe('committed\n')
    expect(onBranch()).toBe('HEAD')

    writeFileSync(join(tree, 'page.txt'), 'from the workspace\n')
    writeFileSync(join(tree, 'new.txt'), 'new\n')
    await expect.poll(() => read('page.txt'), { timeout: 20_000 }).toBe('from the workspace\n')
    await expect.poll(() => read('new.txt')).toBe('new\n')
    expect(read('scratch.txt')).toBeUndefined()
    expect(read('.env')).toBe('SECRET=1\n')
    await expect.poll(() => log().textContent()).toContain('Synced')
    await shot('spotlight-on')
  })

  it('carries on after the app is quit and opened again', async () => {
    await app.close()
    writeFileSync(join(tree, 'page.txt'), 'while it was closed\n')
    await start()
    await openWorkspace()
    await button('Stop').waitFor({ timeout: 20_000 })
    await expect.poll(() => read('page.txt'), { timeout: 20_000 }).toBe('while it was closed\n')
    await expect.poll(() => log().textContent()).toContain('Spotlight is still on')
  })

  it('says why it can’t stop, and can be turned off anyway', async () => {
    // A half-done cherry-pick in the folder, as someone might leave.
    git(repo, 'branch', 'clash', 'main')
    const head = git(repo, 'rev-parse', 'HEAD')
    writeFileSync(join(repo, '.git', 'CHERRY_PICK_HEAD'), `${head}\n`)
    await button('Stop').click()
    await expect
      .poll(() => panel().getByRole('alert').textContent())
      .toContain('cherry-pick is in progress')
    await panel()
      .getByRole('button', { name: 'Turn off without putting the folder back' })
      .waitFor()
    await shot('spotlight-stuck')
    rmSync(join(repo, '.git', 'CHERRY_PICK_HEAD'))
  })

  it('puts the folder back as it was when stopped', async () => {
    await button('Stop').click()
    await button('Spotlight').waitFor({ timeout: 20_000 })
    await expect.poll(() => read('page.txt')).toBe('mine, not committed\n')
    expect(read('scratch.txt')).toBe('untracked\n')
    expect(read('new.txt')).toBeUndefined()
    expect(read('.env')).toBe('SECRET=1\n')
    expect(onBranch()).toBe('main')
    await expect.poll(() => log().textContent()).toContain('back as it was, on main')
    await shot('spotlight-stopped')
  })

  it('starts and stops with ⌘R, and stops when the setting is turned off', async () => {
    await app.clickMenuItem('toggle-run')
    await button('Stop').waitFor({ timeout: 20_000 })
    expect(onBranch()).toBe('HEAD')
    const settings = await openSettings()
    await settings.getByRole('checkbox', { name: 'Use spotlight testing' }).click()
    await settings.getByRole('button', { name: 'Save' }).click()
    // HEAD goes back before the files do.
    await expect.poll(() => read('page.txt'), { timeout: 20_000 }).toBe('mine, not committed\n')
    expect(onBranch()).toBe('main')
    expect(read('scratch.txt')).toBe('untracked\n')
  })
})
