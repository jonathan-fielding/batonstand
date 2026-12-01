import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a recorded Claude session: each turn is saved at
 * both ends under hidden refs, and the transcript lists the files it changed. The recording's
 * tools don't run, so the test changes the files while a turn waits for approval. (Saving and
 * restoring are tested in the backend; that real Claude Code waits for the start checkpoint
 * before changing anything was checked against it.)
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-checkpoints-')))

beforeAll(async () => {
  const repo = join(fixtures, 'shed')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet', '--initial-branch', 'main')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  )
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="shed"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in shed' }).click()
  await page.locator('[data-repo="shed"] [data-state="ready"]').waitFor({ timeout: 20_000 })
}, 40_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const repo = () => join(fixtures, 'shed')
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
const refs = () =>
  git(repo(), 'for-each-ref', '--format=%(refname)', 'refs/batonstand-checkpoints')
    .split('\n')
    .filter(Boolean)
/** The workspace's folder: the repository's second worktree. */
const workspaceFolder = () =>
  git(repo(), 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .find((path) => path !== repo()) as string

const transcript = () => page.getByTestId('transcript')
const changes = () => transcript().getByTestId('changed-files')

describe('turn checkpoints, end to end in the packaged app', () => {
  it('saves each end of a turn and lists the files it changed', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByLabel('Ask before tool calls').click()
    await expect.poll(() => page.getByLabel('Ask before tool calls').isChecked()).toBe(true)
    await page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()

    await page.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('Create hello.txt')
    await page.keyboard.press('Enter')
    await page.getByTestId('approval').waitFor({ timeout: 15_000 })
    await expect.poll(() => refs().filter((ref) => ref.endsWith('-start')).length).toBe(1)
    expect(refs()).toHaveLength(1)
    const folder = workspaceFolder()
    for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) {
      writeFileSync(join(folder, name), `${name}\nsecond line\n`)
    }
    expect(await changes().count()).toBe(0)
    await page.getByTestId('approval').focus()
    await page.keyboard.press('Enter')

    await changes().waitFor({ timeout: 20_000 })
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('idle')
    expect(refs().filter((ref) => ref.endsWith('-end'))).toHaveLength(1)
    expect(await changes().getAttribute('aria-label')).toBe('4 changed files')
    expect(await changes().textContent()).toBe('a.txt+2 −0b.txt+2 −0+2 more+4 −0View diff')
    // Above the turn's end line.
    const kinds = await transcript()
      .locator('li[data-kind]')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-kind')))
    expect(kinds.slice(-2)).toEqual(['changes', 'turnEnd'])
    await changes().getByRole('button', { name: 'Show 2 more changed files' }).click()
    expect(await changes().textContent()).toBe('a.txt+2 −0b.txt+2 −0c.txt+2 −0d.txt+2 −0View diff')

    // The checkpoint refs are private: no branch moved and the files stay uncommitted.
    expect(git(folder, 'log', '--oneline').split('\n')).toHaveLength(1)
    expect(git(folder, 'status', '--porcelain').split('\n')).toHaveLength(4)

    // Kept with the session.
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()
    await changes().waitFor({ timeout: 15_000 })
    expect(await changes().getAttribute('aria-label')).toBe('4 changed files')
  }, 90_000)

  it('shows one turn’s changes on their own', async () => {
    // Made after the turn: part of the workspace's changes, not the turn's.
    writeFileSync(join(workspaceFolder(), 'later.txt'), 'by hand\n')
    const panel = page.getByRole('region', { name: 'Changes', exact: true })
    const files = () =>
      panel
        .locator('button[data-path]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-path')))
    const turn = panel.getByRole('combobox', { name: 'Changes from one turn' })
    await expect.poll(files).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'later.txt'])
    expect(await turn.locator('option').allTextContents()).toEqual([
      'All turns',
      'Create hello.txt · 4 files',
    ])

    await changes().getByRole('button', { name: 'View diff' }).click()
    await expect.poll(files).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt'])
    const diff = page.getByRole('region', { name: 'Changes to a.txt' })
    await diff.getByText('second line').waitFor()
    await diff.getByText('As one turn changed it').waitFor()
    expect(await diff.getByRole('checkbox').count()).toBe(0)
    expect(await panel.getByRole('checkbox').count()).toBe(0)
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'turn-diff.png'),
    })

    await turn.selectOption({ label: 'All turns' })
    await expect.poll(files).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'later.txt'])
    await panel.getByRole('checkbox', { name: 'Viewed later.txt' }).waitFor()
  }, 60_000)
})
