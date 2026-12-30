import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a change reads another repository for context. It is marked
 * "Read only" when the change starts, listed (and updated and removed) on the change's page,
 * added later from a workspace, and picked with `@` in the first prompt of a new workspace.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-references-')))

function makeRepo(name: string) {
  const repo = join(fixtures, name)
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`)
  git('add', '.')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Initial commit',
  )
  return repo
}

beforeAll(async () => {
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  for (const name of ['shop', 'api', 'docs', 'tokens']) {
    await app.setPickedFolder(makeRepo(name))
    await app.clickMenuItem('add-repository')
    await page.waitForSelector(`[data-repo="${name}"]`)
  }
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

/** The copy's chip or row, once it has been made: it names the commit. */
const copied = (name: string) =>
  expect.poll(
    async () => (await page.locator(`[data-reference="${name}"]`).first().textContent()) ?? '',
    {
      timeout: 20_000,
    },
  )

describe('a change that reads repositories for context', () => {
  it('marks one read only when the change starts, and lists it on the change’s page', async () => {
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    const dialog = page.getByRole('dialog', { name: 'New change' })
    await dialog.getByRole('textbox').fill('Show tax on invoices')
    await dialog.getByRole('checkbox', { name: 'shop' }).check()
    await dialog.getByRole('checkbox', { name: 'api' }).check()
    await dialog.getByRole('checkbox', { name: 'docs' }).check()
    await dialog
      .getByRole('group', { name: 'How docs is used' })
      .getByRole('button', {
        name: 'Read only',
      })
      .click()
    // Only the repositories worked in get a workspace.
    await dialog.getByRole('button', { name: 'Create 2 workspaces · read 1' }).click()
    await dialog.waitFor({ state: 'detached' })

    const changePage = page.locator('[data-change-page]')
    await changePage.waitFor()
    await expect.poll(() => changePage.locator('li[data-workspace]').count()).toBe(2)
    const box = changePage.getByRole('region', { name: 'Read for context' })
    await box.waitFor()
    const row = box.locator('[data-reference="docs"]')
    await row.waitFor()
    await row.getByText('read-only').waitFor()
    // Its copy is made in the background, at the repository's default branch.
    await expect
      .poll(async () => (await row.textContent()) ?? '', { timeout: 20_000 })
      .toMatch(/default branch @ [0-9a-f]{7}/)

    await row.getByRole('button', { name: 'Update to latest' }).click()
    // Moved to the same commit again, so it still names one.
    await expect
      .poll(async () => (await row.textContent()) ?? '', { timeout: 20_000 })
      .toMatch(/default branch @ [0-9a-f]{7}/)
    await row.getByRole('button', { name: 'Remove' }).click()
    await row.waitFor({ state: 'detached' })
    await box.getByText('Nothing yet.').waitFor()
  })

  it('adds one later from a workspace, and refuses to read a repository it works in', async () => {
    // A change of one: the workspace's own page offers it.
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    const start = page.getByRole('dialog', { name: 'New change' })
    await start.getByRole('textbox').fill('Add a tokens page')
    await start.getByRole('checkbox', { name: 'tokens' }).check()
    await start.getByRole('button', { name: 'Create 1 workspace' }).click()
    await start.waitFor({ state: 'detached' })
    await page.getByRole('region', { name: /^Workspace / }).waitFor()

    await page.getByRole('button', { name: '+ Read another repository' }).click()
    const add = page.getByRole('dialog', { name: /^Add to / })
    await add
      .getByLabel('Repository to add')
      .selectOption({ label: 'tokens (a workspace is in it)' })
    // It is already a workspace of the change.
    expect(await add.getByRole('button', { name: 'Add for reading' }).isDisabled()).toBe(true)
    await add.getByLabel('Repository to add').selectOption({ label: 'docs' })
    await add.getByRole('button', { name: 'Add for reading' }).click()
    await add.waitFor({ state: 'detached' })
    await page.locator('[data-reference="docs"]').first().waitFor()
    await copied('docs').toMatch(/default branch @ [0-9a-f]{7}/)
  })

  it('picks one with @ in the first prompt of a new workspace', async () => {
    const dialog = page.getByRole('dialog', { name: 'New workspace' })
    await app.clickMenuItem('new-workspace')
    await dialog.waitFor({ timeout: 5_000 })
    await dialog.getByLabel('Repository').selectOption({ label: 'shop' })
    await dialog.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('Show the tax from @api')
    // The repository comes up, marked as read for context.
    const option = page.getByRole('option', { name: /api.*Read for context/ })
    await option.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Enter')
    await dialog.locator('[data-reading="api"]').waitFor()
    await dialog.getByText('Reading for context:').waitFor()

    // A chip can be dismissed, and the Context list brings it back.
    await dialog.getByRole('button', { name: 'Don’t read api' }).click()
    await dialog.locator('[data-reading="api"]').waitFor({ state: 'detached' })
    await dialog.getByRole('button', { name: /^Context/ }).click()
    await dialog.getByRole('checkbox', { name: 'api' }).check()
    await dialog.locator('[data-reading="api"]').waitFor()

    // Sending starts the workspace, and the change reads the repository.
    await dialog.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    await page.getByRole('region', { name: /^Workspace / }).waitFor()
    await page.locator('[data-reference="api"]').first().waitFor({ timeout: 10_000 })
    await copied('api').toMatch(/default branch @ [0-9a-f]{7}/)
  })
})
