import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-workspaces-')))

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim()

/** A clone of a bare remote with a gitignored `.env`. */
function project(): string {
  const upstream = join(fixtures, 'upstream')
  mkdirSync(upstream)
  git(upstream, 'init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(upstream, '.gitignore'), '.env\n')
  git(upstream, 'add', '.')
  git(upstream, 'commit', '--quiet', '-m', 'Initial commit')
  git(fixtures, 'clone', '--quiet', '--bare', upstream, 'remote.git')
  git(fixtures, 'clone', '--quiet', join(fixtures, 'remote.git'), 'shop')
  writeFileSync(join(fixtures, 'shop', '.env'), 'SECRET=1\n')
  return join(fixtures, 'shop')
}

beforeAll(async () => {
  app = await launchApp()
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(project())
  await app.clickMenuItem('add-repository')
  await page.waitForSelector('[data-repo="shop"]')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('creating a workspace, end to end in the packaged app', () => {
  it('creates a worktree from the repository’s + button and shows it become ready', async () => {
    await page.locator('[data-repo="shop"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in shop' }).click()

    const row = page.getByRole('list', { name: 'Workspaces in shop' }).locator('li')
    await expect.poll(() => row.count()).toBe(1)
    await expect.poll(() => row.getAttribute('data-state'), { timeout: 15_000 }).toBe('ready')

    const name = (await row.textContent()) ?? ''
    const path = join(app.userData, 'workspaces', 'shop', name)
    expect(git(path, 'branch', '--show-current')).toBe(name)
    expect(existsSync(join(path, '.env'))).toBe(true)
    expect(existsSync(join(path, '.context'))).toBe(true)
    expect(git(join(fixtures, 'shop'), 'worktree', 'list')).toContain(path)
  })

  it('gives a second workspace a different name', async () => {
    await page.locator('[data-repo="shop"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in shop' }).click()
    const rows = page.getByRole('list', { name: 'Workspaces in shop' }).locator('li')
    await expect.poll(() => rows.count()).toBe(2)
    const names = await rows.allTextContents()
    expect(names[0]).not.toBe(names[1])
  })
})
