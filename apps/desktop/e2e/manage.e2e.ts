import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: renaming a workspace, and removing a repository.
 */

/** For the app's own commits: CI machines have no git identity. */
const gitIdentity = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

describe('renaming and removing', () => {
  let app: RunningApp
  let page: Page
  const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-manage-')))

  function gitRepo(name: string): string {
    const path = join(fixtures, name)
    mkdirSync(path)
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', path, ...args], {
        env: { ...process.env, ...gitIdentity, GIT_CONFIG_GLOBAL: '/dev/null' },
      })
    git('init', '--quiet', '--initial-branch', 'main')
    writeFileSync(join(path, 'README.md'), '# fixture\n')
    git('add', '.')
    git('commit', '--quiet', '-m', 'Initial commit')
    return path
  }

  const sidebar = () => page.locator('aside[aria-label="Sidebar"]')
  const repoRow = (name: string) => page.locator(`nav [data-repo="${name}"]`)
  const header = (name: string) => repoRow(name).locator('button[aria-keyshortcuts]').first()
  const rows = () => page.locator('nav li[data-workspace]')
  const row = (name: string) => page.locator(`nav li[data-workspace="${name}"]`)
  const repoNames = () =>
    page.locator('nav [data-repo]').evaluateAll((items) => items.map((i) => i.dataset.repo))
  const menu = async (target: ReturnType<typeof row>, item: string) => {
    await target.click({ button: 'right' })
    await page.getByRole('menuitem', { name: item, exact: true }).click()
  }
  const field = () => page.getByRole('textbox', { name: 'Workspace name' })
  const shot = (name: string) =>
    sidebar().screenshot({
      path: join(import.meta.dirname, 'output', `${name}.png`),
    })

  /** Makes one and waits for it; not `expect.poll`, as this runs in a hook. */
  async function newWorkspace(repo: string) {
    await header(repo).hover()
    await page.getByRole('button', { name: `New workspace in ${repo}` }).click()
    await page.locator('nav li[data-workspace][data-state="ready"]').waitFor({ timeout: 30_000 })
  }

  beforeAll(async () => {
    app = await launchApp({ env: gitIdentity })
    page = app.page
    await page.waitForSelector('nav[aria-label="Repositories"]')
    for (const name of ['web', 'api']) {
      await app.setPickedFolder(gitRepo(name))
      await app.clickMenuItem('add-repository')
      await repoRow(name).waitFor()
    }
    await newWorkspace('web')
  }, 90_000)

  afterAll(async () => {
    await app?.close()
    rmSync(fixtures, { recursive: true, force: true })
  })

  it('renames a workspace from its menu, and goes back to the usual name', async () => {
    const original = (await rows().first().getAttribute('data-workspace')) ?? ''

    // Esc leaves the name as it was.
    await menu(row(original), 'Rename')
    await expect.poll(() => field().inputValue()).toBe(original)
    await field().fill('Not this')
    await field().press('Escape')
    await expect.poll(() => row(original).count()).toBe(1)

    await menu(row(original), 'Rename')
    await shot('rename-field')
    // The old name is selected, so typing replaces it.
    await page.keyboard.type('Checkout flow')
    await page.keyboard.press('Enter')
    await expect.poll(() => row('Checkout flow').count()).toBe(1)
    await row('Checkout flow').getByRole('button').first().click()
    await expect
      .poll(() => page.getByRole('heading', { name: 'Checkout flow', level: 1 }).count())
      .toBe(1)
    await shot('renamed')

    await menu(row('Checkout flow'), 'Reset name')
    await expect.poll(() => row(original).count()).toBe(1)
    await row(original).click({ button: 'right' })
    expect(await page.getByRole('menuitem', { name: 'Reset name' }).count()).toBe(0)
    await page.keyboard.press('Escape')
  })

  it('removes a repository and its workspaces, leaving its folder', async () => {
    const workspaces = await page.evaluate(
      async () => await window.api.invoke('workspaces.list', {}),
    )
    const worktree = workspaces.ok ? (workspaces.value.workspaces[0]?.directoryPath ?? '') : ''
    expect(existsSync(worktree)).toBe(true)

    // Cancel changes nothing.
    await menu(header('web'), 'Remove repository…')
    const dialog = page.getByRole('dialog', { name: 'Remove repository?' })
    await expect.poll(() => dialog.textContent()).toContain('and its 1 workspace will be removed')
    await page.screenshot({
      path: join(import.meta.dirname, 'output', 'remove-dialog.png'),
    })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect((await repoNames()).sort()).toEqual(['api', 'web'])

    // With its workspace on screen, it goes from there too.
    await rows().first().getByRole('button').first().click()
    await menu(header('web'), 'Remove repository…')
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect.poll(repoNames, { timeout: 30_000 }).toEqual(['api'])
    await expect.poll(() => rows().count()).toBe(0)
    await expect.poll(() => page.getByRole('region', { name: /^Workspace / }).count()).toBe(0)
    expect(existsSync(worktree)).toBe(false)
    expect(existsSync(join(fixtures, 'web', 'README.md'))).toBe(true)
    await shot('removed')
  })

  it('removes the last one from its settings page', async () => {
    await header('api').click()
    await page.getByRole('button', { name: 'Remove…' }).click()
    await page
      .getByRole('dialog', { name: 'Remove repository?' })
      .getByRole('button', { name: 'Remove', exact: true })
      .click()
    await expect.poll(() => page.getByText('No repositories yet.').count()).toBe(1)
    expect(app.errors()).toEqual([])
  })
})
