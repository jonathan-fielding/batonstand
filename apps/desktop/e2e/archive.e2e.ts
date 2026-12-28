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
 * In the packaged debug build, with a recorded Claude session: archiving a workspace
 * removes its worktree, and restoring it gives back the same files and transcript.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-archive-')))
const userData = join(fixtures, 'user-data')
const repo = join(fixtures, 'barn')
const pidFile = join(fixtures, 'server.pid')
const scriptLog = join(fixtures, 'archive-script.log')
let name = ''
let folder = ''

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim()

const launch = async () => {
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(repo)
  git(repo, 'init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(repo, 'tracked.txt'), 'as committed\n')
  writeFileSync(join(repo, '.gitignore'), '.env\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '-m', 'Initial commit')
  writeFileSync(join(repo, '.env'), 'TOKEN=local\n')
  await launch()
  // The tests find workspaces by name, which a renamed branch would change.
  await page.evaluate(() =>
    window.api.invoke('settings.set', { key: 'git.autoRenameBranches', value: false }),
  )
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="barn"] > div > button:not([aria-expanded])').first().click()
  await page.getByLabel('Run script').fill(`echo $$ > ${pidFile}; echo serving; sleep 300`)
  await page
    .getByLabel('Archive script')
    .fill(`echo "archiving $BATONSTAND_WORKSPACE_NAME" | tee -a ${scriptLog}`)
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved').waitFor()
  await page.locator('[data-repo="barn"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in barn' }).click()
  const row = page.locator('[data-repo="barn"] [data-state="ready"]')
  await row.waitFor({ timeout: 20_000 })
  name = (await row.getAttribute('data-workspace')) as string
  folder = join(userData, 'workspaces', 'barn', name)
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const row = () => page.locator(`[data-workspace="${name}"]`)
const open = () => row().locator('button[data-row]').click()
const transcript = () => page.getByTestId('transcript')
const message = () => page.getByRole('textbox', { name: 'Message' })
const status = () => page.getByTestId('workspace-status').textContent()
const dialog = () => page.getByRole('dialog')
const terminals = () => page.getByRole('region', { name: 'Terminals' })
const content = (path: string) => readFileSync(join(folder, path), 'utf8')
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** What the user said and what Claude did, without anything that changes as it's shown. */
const said = async () => ({
  messages: await transcript().getByTestId('user-message').allTextContents(),
  turns: await transcript().getByTestId('turn-meta').allTextContents(),
  events: await transcript().getAttribute('data-event-count'),
})
const files = () => ({
  tracked: content('tracked.txt'),
  untracked: content('notes/new.txt'),
  context: content('.context/plan.md'),
  status: git(folder, 'status', '--porcelain', '--untracked-files=all'),
  log: git(folder, 'log', '--format=%H %s'),
})

async function turn(text: string, count: number) {
  await message().click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => transcript().getByTestId('turn-meta').count(), { timeout: 20_000 })
    .toBe(count)
  await expect.poll(() => transcript().getAttribute('data-status')).toBe('idle')
}

async function show(filter: 'Active' | 'Archived') {
  await page.getByTestId('sidebar').getByRole('button', { name: 'View options' }).click()
  await page.getByRole('menuitemradio', { name: filter }).click()
}

describe('archive and restore, end to end in the packaged app', () => {
  let before: { said: Awaited<ReturnType<typeof said>>; files: ReturnType<typeof files> }

  it('archives a workspace: saved, stopped and its worktree gone', async () => {
    await open()
    await page.locator('[role="tab"][data-chat]').first().click()
    await turn('remember this', 1)
    // Work of each kind: a commit, an uncommitted change, a new file and a note in .context.
    writeFileSync(join(folder, 'committed.txt'), 'committed\n')
    git(folder, 'add', 'committed.txt')
    git(folder, 'commit', '--quiet', '-m', 'Work')
    writeFileSync(join(folder, 'tracked.txt'), 'changed, not committed\n')
    mkdirSync(join(folder, 'notes'))
    writeFileSync(join(folder, 'notes', 'new.txt'), 'untracked\n')
    writeFileSync(join(folder, '.context', 'plan.md'), '# Plan\n')
    await app.clickMenuItem('toggle-run')
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8')).toBeTruthy()
    const server = Number(readFileSync(pidFile, 'utf8'))
    expect(alive(server)).toBe(true)
    before = { said: await said(), files: files() }

    // The row's button, with no question: nothing would be lost.
    await row().hover()
    await page.getByRole('button', { name: `Archive ${name}` }).click()
    await expect.poll(status, { timeout: 20_000 }).toBe('Archived')
    expect(await dialog().count()).toBe(0)
    await expect.poll(() => existsSync(folder), { timeout: 20_000 }).toBe(false)
    expect(alive(server)).toBe(false)
    expect(readFileSync(scriptLog, 'utf8')).toBe(`archiving ${name}\n`)
    expect(git(repo, 'worktree', 'list')).not.toContain(folder)
    await expect.poll(() => row().count()).toBe(0)
    // Its chat can still be read, but not continued.
    expect(await said()).toEqual(before.said)
    await page.getByText('Unarchive this workspace to use terminals.').waitFor()
    await page.getByText('Unarchive the workspace to continue the chat').waitFor()
    expect(await message().count()).toBe(0)
    await page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, 'archived.png') })
    // What the archive script said.
    await page.getByRole('tab', { name: 'Archive log' }).click()
    await expect
      .poll(() => page.getByRole('log', { name: 'Archive log' }).textContent())
      .toContain(`\narchiving ${name}\n\nExit: 0\n`)
    await page.locator('[role="tab"][data-chat]').first().click()
  }, 90_000)

  it('restores the same files and transcript, after a restart too', async () => {
    await app.close()
    await launch()
    expect(await row().count()).toBe(0)
    await show('Archived')
    await open()
    await expect.poll(status).toBe('Archived')
    await expect.poll(said, { timeout: 15_000 }).toEqual(before.said)

    await page.getByRole('button', { name: 'Unarchive this workspace' }).click()
    await expect.poll(status, { timeout: 20_000 }).toBe('Ready')
    expect(files()).toEqual(before.files)
    expect(content('.env')).toBe('TOKEN=local\n')
    expect(await said()).toEqual(before.said)
    await expect.poll(() => row().count()).toBe(0)
    await show('Active')
    await expect.poll(() => row().getAttribute('data-state')).toBe('ready')
    // The terminal tab kept its history, and the chat carries on.
    await terminals().getByRole('tab', { name: /Run$/ }).click()
    await expect
      .poll(() =>
        terminals()
          .getByTestId('terminal')
          .evaluate(
            (element) =>
              (element as Element & { terminalText?: () => string }).terminalText?.() ?? '',
          ),
      )
      .toMatch(/serving[\s\S]*Stopped\./)
    await turn('and carry on', 2)
  }, 90_000)

  it('asks before losing a nested repository, and offers a new branch if its own is gone', async () => {
    const nested = join(folder, 'vendor')
    mkdirSync(nested)
    git(nested, 'init', '--quiet')
    writeFileSync(join(nested, 'only-here.txt'), 'x\n')

    const branch = git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')
    await app.clickMenuItem('archive-workspace')
    await dialog().getByText('vendor').waitFor()
    await dialog().getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => dialog().count()).toBe(0)
    expect(await status()).toBe('Ready')
    expect(existsSync(join(nested, 'only-here.txt'))).toBe(true)

    await app.clickMenuItem('archive-workspace')
    await dialog().getByRole('button', { name: 'Discard and archive' }).click()
    await expect.poll(() => existsSync(folder), { timeout: 20_000 }).toBe(false)

    const head = git(repo, 'rev-parse', branch)
    git(repo, 'branch', '--quiet', '-D', branch)
    await page.getByRole('button', { name: 'Unarchive this workspace' }).click()
    await dialog().getByText('has been deleted or renamed').waitFor()
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'restore-dialog.png'),
    })
    await dialog().getByRole('button', { name: 'Restore to new branch' }).click()
    await expect.poll(status, { timeout: 20_000 }).toBe('Ready')
    expect(git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(`${branch}-restored`)
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head)
    expect(content('tracked.txt')).toBe('changed, not committed\n')
    expect(content('.context/plan.md')).toBe('# Plan\n')
    // The workspace goes by its new branch; its folder stays where it was.
    name = `${name}-restored`
    await expect.poll(() => row().count()).toBe(1)
  }, 90_000)

  it('deletes the branch on archive when that’s turned on', async () => {
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByText('Git', { exact: true })
      .click()
    const prefix = page.getByRole('textbox', { name: 'Branch name prefix' })
    await prefix.fill('a b/')
    await page.getByText('Git can’t start a branch name with that.').waitFor()
    const savePrefix = page.getByRole('button', { name: 'Save branch name prefix' })
    expect(await savePrefix.isDisabled()).toBe(true)
    await prefix.fill('me/')
    await savePrefix.click()
    await expect.poll(() => savePrefix.isDisabled()).toBe(true)
    const remove = page.getByRole('checkbox', { name: 'Delete branch on archive' })
    await remove.click()
    await expect.poll(() => remove.isChecked()).toBe(true)
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'git-settings.png'),
    })

    await open()
    const branch = git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')
    const head = git(folder, 'rev-parse', 'HEAD')
    await app.clickMenuItem('archive-workspace')
    await expect.poll(() => git(repo, 'branch', '--list', branch), { timeout: 20_000 }).toBe('')
    await page.getByRole('button', { name: 'Unarchive this workspace' }).click()
    await dialog().getByRole('button', { name: 'Restore to new branch' }).click()
    await expect.poll(status, { timeout: 20_000 }).toBe('Ready')
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head)
    expect(content('tracked.txt')).toBe('changed, not committed\n')

    // A new workspace starts with the prefix.
    await page.locator('[data-repo="barn"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in barn' }).click()
    await expect.poll(() => git(repo, 'branch', '--list', 'me/*')).not.toBe('')
  }, 90_000)
})
