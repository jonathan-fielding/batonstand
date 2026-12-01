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

/**
 * In the packaged debug build: a project of two repositories, and a workspace of it
 * with a checkout of each, whose changes and checkpoints cover both. The agent is replayed and
 * its tools don't run, so the test changes the files while a turn waits for approval.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-projects-')))

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { encoding: 'utf8' },
  ).trim()

beforeAll(async () => {
  for (const name of ['api', 'web']) {
    const repo = join(fixtures, name)
    mkdirSync(repo)
    git(repo, 'init', '--quiet', '--initial-branch', 'main')
    writeFileSync(join(repo, 'shared.txt'), `${name} one\n`)
    git(repo, 'add', '-A')
    git(repo, 'commit', '--quiet', '-m', 'Files')
  }
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  for (const name of ['api', 'web']) {
    await app.setPickedFolder(join(fixtures, name))
    await app.clickMenuItem('add-repository')
    await page.locator(`[data-repo="${name}"]`).waitFor()
  }
}, 40_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined

/** The workspace's folder, from where `api` says its worktree is. */
const workspaceFolder = () =>
  git(join(fixtures, 'api'), 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .find((path) => path !== join(fixtures, 'api'))
    ?.replace(/\/api$/, '') as string
const file = (path: string) => join(workspaceFolder(), path)
const content = (path: string) => readFileSync(file(path), 'utf8')

const transcript = () => page.getByTestId('transcript')
const message = () => page.getByRole('textbox', { name: 'Message' })
const dialog = () => page.getByRole('dialog')
const turnsEnded = () => transcript().getByTestId('turn-meta').count()
const workspaceRow = () => page.locator('[data-repo="shop"] [data-state="ready"] button[data-row]')
const changes = () => page.getByRole('tab', { name: /^Changes/ })

describe('multi-repository projects, end to end in the packaged app', () => {
  it('makes a project of two repositories', async () => {
    await page.getByRole('button', { name: 'New project' }).click()
    const form = page.getByRole('dialog', { name: 'New project' })
    await form.getByRole('textbox', { name: 'Name' }).fill('shop')
    const create = form.getByRole('button', { name: 'Create project' })
    await form.getByRole('checkbox', { name: /^api/ }).click()
    expect(await create.isDisabled()).toBe(true)
    await form.getByRole('checkbox', { name: /^web/ }).click()
    await shot('project-new')
    await create.click()
    await expect.poll(() => dialog().count()).toBe(0)
    const settings = page.getByRole('region', { name: 'Project shop' })
    await settings.waitFor()
    expect(await settings.textContent()).toContain('Project · api, web')
    // What only a repository's folder can do isn't offered.
    expect(await settings.getByText('Use spotlight testing').isVisible()).toBe(false)
    await shot('project-settings')
  })

  it('makes a workspace with a checkout of each, on one branch', async () => {
    await page.locator('[data-repo="shop"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in shop' }).click()
    await workspaceRow().waitFor({ timeout: 20_000 })
    const folder = workspaceFolder()
    expect(existsSync(join(folder, '.git'))).toBe(false)
    const branches = ['api', 'web'].map((name) =>
      git(join(folder, name), 'branch', '--show-current'),
    )
    expect(branches[0]).toBe(branches[1])
    await workspaceRow().click()
    const section = page.getByRole('region', { name: /^Workspace / })
    await expect.poll(() => section.textContent()).toContain(`${branches[0]} in api, web`)
    // A git header line each.
    await expect.poll(() => page.getByTestId('git-actions').count()).toBe(2)
  })

  it('shows both repositories’ changes, and rewinds both', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByLabel('Ask before tool calls').click()
    await expect.poll(() => page.getByLabel('Ask before tool calls').isChecked()).toBe(true)
    await workspaceRow().click()
    await page.locator('[role="tab"][data-chat]').first().click()

    await message().click()
    await page.keyboard.type('change both')
    await page.keyboard.press('Enter')
    await page.getByTestId('approval').waitFor({ timeout: 15_000 })
    writeFileSync(file('api/shared.txt'), 'api two\n')
    writeFileSync(file('web/added.txt'), 'added\n')
    await page.getByTestId('approval').focus()
    await page.keyboard.press('Enter')
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(1)

    await changes().click()
    await expect.poll(() => changes().textContent()).toContain('2')
    const changed = transcript().getByTestId('changed-files')
    await expect
      .poll(() => changed.locator('li[title="api/shared.txt"]').count(), { timeout: 20_000 })
      .toBe(1)
    expect(await changed.locator('li[title="web/added.txt"]').count()).toBe(1)
    // A file of the second repository opens as a diff.
    const panel = page.getByRole('region', { name: 'Changes', exact: true })
    await panel.locator('button[data-path="web/added.txt"]').click()
    await page.getByTestId('diff-scroll').getByText('added', { exact: true }).first().waitFor()
    await shot('project-diff')

    await page.locator('[role="tab"][data-chat]').first().click()
    await transcript().getByRole('button', { name: 'Rewind to this message' }).first().click()
    await dialog().getByRole('button', { name: 'Rewind' }).click()
    await expect.poll(() => dialog().count(), { timeout: 20_000 }).toBe(0)
    expect(content('api/shared.txt')).toBe('api one\n')
    expect(existsSync(file('web/added.txt'))).toBe(false)
    await expect.poll(() => changes().textContent()).toContain('0')
  }, 90_000)

  it('archives it and brings both checkouts back', async () => {
    writeFileSync(file('api/shared.txt'), 'kept\n')
    writeFileSync(file('web/kept.txt'), 'kept\n')
    const folder = workspaceFolder()
    await app.clickMenuItem('archive-workspace')
    const unarchive = page.getByRole('button', { name: 'Unarchive this workspace' })
    // Changes aren't lost by archiving, so it may not ask.
    const confirm = dialog().getByRole('button', { name: /^Archive/ })
    await expect.poll(async () => (await confirm.count()) + (await unarchive.count())).toBe(1)
    if (await confirm.count()) await confirm.click()
    await unarchive.waitFor({ timeout: 20_000 })
    await expect.poll(() => existsSync(folder), { timeout: 20_000 }).toBe(false)
    await unarchive.click()
    await expect
      .poll(() => existsSync(join(folder, 'web/kept.txt')), { timeout: 20_000 })
      .toBe(true)
    await expect
      .poll(() => readFileSync(join(folder, 'api/shared.txt'), 'utf8'), { timeout: 20_000 })
      .toBe('kept\n')
  }, 60_000)
})
