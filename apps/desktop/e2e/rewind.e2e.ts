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
 * In the packaged debug build, with a recorded Claude session: rewinding to a
 * message puts the files back, hides it and what followed, and returns it to the message box;
 * a turn's change to one file can be undone. The recording's tools don't run, so the test
 * changes the files while a turn waits for approval. (That the real Claude Code forgets the
 * reverted messages was checked against it.)
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-rewind-')))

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
const workspaceFolder = () =>
  git(repo(), 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
    .find((path) => path !== repo()) as string
const file = (name: string) => join(workspaceFolder(), name)
const content = (name: string) => readFileSync(file(name), 'utf8')

const transcript = () => page.getByTestId('transcript')
const message = () => page.getByRole('textbox', { name: 'Message' })
const messages = () => transcript().getByTestId('user-message').allTextContents()
const idle = () =>
  expect.poll(() => transcript().getAttribute('data-status'), { timeout: 20_000 }).toBe('idle')
const turnsEnded = () => transcript().getByTestId('turn-meta').count()
const dialog = () => page.getByRole('dialog')

async function send(text: string) {
  await message().click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Waits for the turn's approval, changes files as its tool would, and allows it. */
async function approveWith(change: () => void) {
  await page.getByTestId('approval').waitFor({ timeout: 15_000 })
  change()
  await page.getByTestId('approval').focus()
  await page.keyboard.press('Enter')
}

describe('rewind and undo, end to end in the packaged app', () => {
  it('rewinds to a message and undoes a file’s changes', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByLabel('Ask before tool calls').click()
    await expect.poll(() => page.getByLabel('Ask before tool calls').isChecked()).toBe(true)
    await page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()

    // Three turns: the first and third change files.
    await send('first')
    await approveWith(() => writeFileSync(file('notes.txt'), 'from the first turn\n'))
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(1)
    await idle()
    await send('second')
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(2)
    await idle()
    await send('third')
    await approveWith(() => {
      writeFileSync(file('notes.txt'), 'from the third turn\n')
      writeFileSync(file('extra.txt'), 'extra\n')
    })
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(3)
    await idle()

    // Esc backs out of the question.
    const rewindThird = transcript().getByRole('button', { name: 'Rewind to this message' }).nth(2)
    await rewindThird.click()
    await dialog().waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => dialog().count()).toBe(0)
    expect(content('notes.txt')).toBe('from the third turn\n')

    // Rewinding puts the files back and returns the message to the box.
    await rewindThird.click()
    expect(await dialog().getByRole('checkbox').isChecked()).toBe(true)
    await dialog().getByRole('button', { name: 'Rewind' }).click()
    await expect.poll(() => dialog().count(), { timeout: 20_000 }).toBe(0)
    await expect.poll(messages).toEqual(['first', 'second'])
    expect(await turnsEnded()).toBe(2)
    expect(content('notes.txt')).toBe('from the first turn\n')
    expect(existsSync(file('extra.txt'))).toBe(false)
    await expect.poll(() => message().textContent()).toBe('third')

    // The first turn's change can be undone; it added the file, so the file goes.
    await transcript().getByRole('button', { name: 'Undo changes to notes.txt' }).click()
    await dialog().getByRole('button', { name: 'Undo changes' }).click()
    await expect.poll(() => dialog().count(), { timeout: 20_000 }).toBe(0)
    await expect
      .poll(() => transcript().getByTestId('file-reverted').textContent())
      .toBe('Undid changes to notes.txt')
    expect(existsSync(file('notes.txt'))).toBe(false)
    expect(await transcript().getByTestId('changed-files').textContent()).toContain('undone')

    // Still so after a reload.
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()
    await expect.poll(messages, { timeout: 15_000 }).toEqual(['first', 'second'])
    expect(await transcript().getByTestId('file-reverted').count()).toBe(1)

    // A working turn can be rewound: it stops. This time the files stay.
    await message().click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    await send('fourth')
    await send('fifth, queued')
    await page
      .getByTestId('approval')
      .or(transcript().getByTestId('turn-meta').nth(2))
      .first()
      .waitFor()
    await transcript().getByRole('button', { name: 'Rewind to this message' }).nth(2).click()
    writeFileSync(file('keep.txt'), 'keep\n')
    await dialog().getByRole('checkbox').click()
    await dialog().getByRole('button', { name: 'Rewind' }).click()
    await expect.poll(() => dialog().count(), { timeout: 20_000 }).toBe(0)
    await expect.poll(messages).toEqual(['first', 'second'])
    await idle()
    expect(await page.getByTestId('approval').count()).toBe(0)
    expect(await page.getByText('fifth, queued').count()).toBe(0)
    expect(content('keep.txt')).toBe('keep\n')
    await expect.poll(() => message().textContent()).toBe('fourth')
  }, 150_000)

  it('blocks resetting files while a rebase is in progress, and says why', async () => {
    // A real rebase, stopped at a conflict.
    const commit = (text: string) => {
      writeFileSync(file('clash.txt'), `${text}\n`)
      git(workspaceFolder(), 'add', 'clash.txt')
      git(
        workspaceFolder(),
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--quiet',
        '-m',
        text,
      )
    }
    const branch = git(workspaceFolder(), 'branch', '--show-current')
    git(workspaceFolder(), 'switch', '--quiet', '-c', 'theirs')
    commit('theirs')
    git(workspaceFolder(), 'switch', '--quiet', branch)
    commit('ours')
    expect(() =>
      git(
        workspaceFolder(),
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'rebase',
        'theirs',
      ),
    ).toThrow()
    const conflicted = content('clash.txt')

    await transcript().getByRole('button', { name: 'Rewind to this message' }).first().click()
    // The last rewind left the files alone, and that choice is remembered.
    await expect.poll(() => dialog().getByRole('checkbox').isChecked()).toBe(false)
    await dialog().getByRole('checkbox').click()
    await expect.poll(() => dialog().getByRole('checkbox').isChecked()).toBe(true)
    await dialog().getByRole('button', { name: 'Rewind' }).click()
    await expect
      .poll(() => dialog().getByRole('alert').textContent())
      .toBe(
        'A rebase is in progress in this workspace. Finish or abort it before resetting its files.',
      )
    await page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? app.userData, 'busy.png') })
    await dialog().getByRole('button', { name: 'Cancel' }).click()
    expect(content('clash.txt')).toBe(conflicted)
    expect(await messages()).toEqual(['first', 'second'])

    // Aborted, it goes through.
    git(workspaceFolder(), 'rebase', '--abort')
    await transcript().getByRole('button', { name: 'Rewind to this message' }).first().click()
    await dialog().getByRole('button', { name: 'Rewind' }).click()
    await expect.poll(() => dialog().count(), { timeout: 20_000 }).toBe(0)
    await expect.poll(messages).toEqual([])
  }, 90_000)
})
