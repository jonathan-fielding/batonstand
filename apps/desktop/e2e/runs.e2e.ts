import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with real processes: the run script and an action in the
 * Run tab, ⌘R, and non-concurrent mode, where two workspaces run one at a time.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-runs-')))
const userData = join(fixtures, 'user-data')
const log = join(fixtures, 'runs.log')
const names: string[] = []

/** Says when it starts and when it's told to end, and runs until then. */
const SERVER = `trap 'echo "stop $BATONSTAND_WORKSPACE_NAME" >> ${log}; exit' TERM
echo $$ > ${fixtures}/$BATONSTAND_WORKSPACE_NAME.pid
echo "start $BATONSTAND_WORKSPACE_NAME" >> ${log}
echo "serving on $BATONSTAND_PORT"
sleep 300 & wait`

const launch = async () => {
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'site')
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
    'x',
  )
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.waitForSelector('[data-repo="site"]')
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const panel = () => page.getByRole('region', { name: 'Terminals' })
const runTab = () => panel().getByRole('tab', { name: /Run$/ })
const button = (name: 'Run' | 'Stop') => panel().getByRole('button', { name, exact: true })
const screen = () =>
  panel()
    .getByTestId('terminal')
    // The screen is drawn on a canvas: the element offers its text.
    .evaluate(
      (element) => (element as Element & { terminalText?: () => string }).terminalText?.() ?? '',
    )
const shows = (what: string | RegExp) => expect.poll(screen, { timeout: 20_000 }).toMatch(what)
const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
const pidOf = (name: string) => Number(readFileSync(join(fixtures, `${name}.pid`), 'utf8'))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const openRepository = () =>
  page.locator('[data-repo="site"] > div > button:not([aria-expanded])').first().click()
async function open(name: string) {
  await page.locator(`[data-workspace="${name}"] button[data-row]`).click()
  await page.getByRole('region', { name: `Workspace ${name}` }).waitFor()
}
async function save() {
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved').waitFor()
}

describe('the run script and actions, end to end in the packaged app', () => {
  it('are set up on the repository’s page, and kept', async () => {
    await openRepository()
    await page.getByLabel('Run script').fill(SERVER)
    await page.getByRole('radio', { name: /One workspace at a time/ }).check()
    await page.getByRole('button', { name: 'Add action' }).click()
    expect(await page.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true)
    await page.getByLabel('Name of action 1').fill('Test')
    await page.getByLabel('Command of action 1').fill('echo "tests passed"; exit 0')
    await page.getByLabel('Archive script').fill('echo archived')
    await save()
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'run-settings.png'),
    })
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await openRepository()
    expect(await page.getByLabel('Run script').inputValue()).toBe(SERVER)
    expect(await page.getByLabel('Name of action 1').inputValue()).toBe('Test')
    expect(await page.getByLabel('Archive script').inputValue()).toBe('echo archived')
    expect(await page.getByRole('radio', { name: /One workspace/ }).isChecked()).toBe(true)

    for (let count = 1; count <= 2; count++) {
      await page.locator('[data-repo="site"] > div').hover()
      await page.getByRole('button', { name: 'New workspace in site' }).click()
      await expect
        .poll(() => page.locator('[data-repo="site"] [data-state="ready"]').count(), {
          timeout: 20_000,
        })
        .toBe(count)
    }
    for (const workspace of await page.locator('[data-repo="site"] [data-workspace]').all()) {
      names.push((await workspace.getAttribute('data-workspace')) as string)
    }
    expect(names).toHaveLength(2)
  }, 90_000)

  it('runs one workspace at a time in non-concurrent mode, with ⌘R', async () => {
    const [first, second] = names as [string, string]
    await open(first)
    await runTab().waitFor()
    await panel().getByText('Test your changes here.').waitFor()
    await app.clickMenuItem('toggle-run')
    await shows(/serving on 550\d0/)
    const port = /serving on (\d+)/.exec(await screen())?.[1]
    await button('Stop').waitFor()
    const running = pidOf(first)
    expect(alive(running)).toBe(true)

    await open(second)
    await button('Run').click()
    await shows(/serving on 550\d0/)
    const secondPort = /serving on (\d+)/.exec(await screen())?.[1]
    expect(secondPort).toMatch(/^\d+$/)
    expect(secondPort).not.toBe(port)
    // The first had ended before the second started.
    expect(lines()).toEqual([`start ${first}`, `stop ${first}`, `start ${second}`])
    expect(alive(running)).toBe(false)
    expect(alive(pidOf(second))).toBe(true)
    await page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, 'run-tab.png') })

    await open(first)
    await runTab().click()
    await shows('Stopped.')
    await button('Run').waitFor()
    // And back again.
    await app.clickMenuItem('toggle-run')
    await button('Stop').waitFor()
    await expect.poll(lines).toHaveLength(5)
    expect(lines().slice(3)).toEqual([`stop ${second}`, `start ${first}`])
  }, 90_000)

  it('stops with ⌘R, and runs an action from the same tab', async () => {
    const [first] = names as [string, string]
    const running = pidOf(first)
    await app.clickMenuItem('toggle-run')
    await button('Run').waitFor()
    await shows('Stopped.')
    expect(alive(running)).toBe(false)

    await panel().getByRole('combobox', { name: 'Action to run' }).selectOption({ label: 'Test' })
    await panel().getByText('Press ⌘R to run Test.').waitFor()
    await button('Run').click()
    await shows(/tests passed[\s\S]*Exited with code 0\./)
    await button('Run').waitFor()
  }, 60_000)

  it('runs side by side once the mode says so, and ends it all on quitting', async () => {
    const [first, second] = names as [string, string]
    await openRepository()
    await page.getByRole('radio', { name: /Side by side/ }).check()
    await save()
    for (const name of [first, second]) {
      await open(name)
      await runTab().click()
      await panel()
        .getByRole('combobox', { name: 'Action to run' })
        .selectOption({ label: 'Run script' })
      await button('Run').click()
      await button('Stop').waitFor()
      await shows('serving on')
    }
    const pids = [pidOf(first), pidOf(second)]
    expect(pids.map(alive)).toEqual([true, true])
    await app.close()
    await expect.poll(() => pids.map(alive)).toEqual([false, false])

    await launch()
    await open(second)
    await runTab().click()
    await shows(/serving on[\s\S]*Stopped\./)
    // Not started again by itself.
    await button('Run').waitFor()
  }, 90_000)
})
