import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with real shells: terminals per workspace, the running
 * program in the tab, output kept over a window reload and over a restart of the app. The shell
 * reads startup files of the test's own (`ZDOTDIR`), not the user's.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-terminal-')))
const userData = join(fixtures, 'user-data')
const zdotdir = join(fixtures, 'zsh')
const violations: string[] = []

const launch = async (args?: string[]) => {
  app = await launchApp({ userData, args, env: { ZDOTDIR: zdotdir, SHELL: '/bin/zsh' } })
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="shed"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(zdotdir)
  writeFileSync(join(zdotdir, '.zshrc'), 'PROMPT="ready> "\n')
  const repo = join(fixtures, 'shed')
  mkdirSync(repo)
  // Prints a numbered line a few times a second: a long-running command.
  writeFileSync(
    join(repo, 'ticks.sh'),
    'i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo "tick $i."; sleep 0.15; done; echo "ticks over"\n',
  )
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet', '--initial-branch', 'main')
  git('add', '.')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'x',
  )
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="shed"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in shed' }).click()
  await page.locator('[data-repo="shed"] [data-state="ready"]').waitFor({ timeout: 20_000 })
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const panel = () => page.getByRole('region', { name: 'Terminals' })
/** The height of the right panel's lower part. */
const bottomHeight = () =>
  page
    .locator('#bottom-panel')
    .evaluate((element) => Math.round(element.getBoundingClientRect().height))
const tabs = () => panel().getByRole('tab')
const screen = () =>
  panel()
    .getByTestId('terminal')
    // The screen is drawn on a canvas: the element offers its text.
    .evaluate(
      (element) => (element as Element & { terminalText?: () => string }).terminalText?.() ?? '',
    )
const shows = (what: string | RegExp) => expect.poll(screen, { timeout: 20_000 }).toMatch(what)
const ticks = async () => [...(await screen()).matchAll(/^tick (\d+)\./gm)].map((m) => Number(m[1]))

async function type(command: string) {
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
}

describe('terminals, end to end in the packaged app', () => {
  it('opens a shell in the workspace with ⌘J, drawn despite the content security policy', async () => {
    await openWorkspace()
    await panel().waitFor()
    expect(await tabs().count()).toBe(0)
    await app.clickMenuItem('toggle-terminal')
    await shows('ready> ')
    await expect.poll(() => tabs().allTextContents()).toEqual(['Terminal'])
    // The keyboard is in the terminal.
    await type('basename "$PWD"; echo "size $(tput cols)"')
    await shows(/size \d+/)
    const cols = Number(/size (\d+)/.exec(await screen())?.[1])
    // Fitted to the panel, not the 80 it was created with.
    expect(cols).toBeGreaterThan(15)
    expect(cols).not.toBe(80)
    // xterm.js's own styles were allowed in.
    expect(
      await panel()
        .getByTestId('terminal')
        .evaluate((element) =>
          [...element.querySelectorAll('style')].every((style) => style.sheet !== null),
        ),
    ).toBe(true)
  }, 60_000)

  it('keeps a long-running command’s output over a window reload', async () => {
    await type('/bin/sh ticks.sh')
    await shows('tick 3.')
    await expect.poll(() => tabs().allTextContents()).toEqual(['sh'])
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await openWorkspace()
    await shows('ticks over\nready> ')
    expect(await ticks()).toEqual(Array.from({ length: 60 }, (_, i) => i + 1))
    await expect.poll(() => tabs().allTextContents()).toEqual(['Terminal'])
  }, 60_000)

  it('marks a failed command, holds up to five, and asks before closing a busy one', async () => {
    await panel().getByTestId('terminal').click()
    await type('false')
    await panel().getByRole('img', { name: 'The last command failed with code 1' }).waitFor()
    const add = panel().getByRole('button', { name: 'New terminal' })
    for (let count = 2; count <= 5; count++) {
      await add.click()
      await expect.poll(() => tabs().count()).toBe(count)
    }
    expect(await add.isDisabled()).toBe(true)
    // All five names stay readable: the tabs wrap onto a second row.
    expect(
      await tabs()
        .locator('span.truncate')
        .evaluateAll((names) => names.map((n) => n.scrollWidth <= n.clientWidth)),
    ).toEqual([true, true, true, true, true])
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'terminal-tabs.png'),
    })
    // The newest is shown and has the keyboard.
    await shows('ready> ')
    await type('sleep 30')
    await expect.poll(() => tabs().last().textContent()).toBe('sleep')
    await panel().getByRole('button', { name: 'Close Terminal 5' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close terminal' }).click()
    await expect.poll(() => tabs().count()).toBe(4)
    for (const number of [4, 3, 2]) {
      await panel()
        .getByRole('button', { name: `Close Terminal ${number}` })
        .click()
      await expect.poll(() => tabs().count()).toBe(number - 1)
    }
  }, 60_000)

  it('collapses to its tab bar with ⌘J from inside the terminal, and opens again', async () => {
    await tabs().first().click()
    await shows('ready> ')
    await app.clickMenuItem('toggle-terminal')
    await expect.poll(bottomHeight).toBe(32)
    expect(await panel().getByTestId('terminal').count()).toBe(0)
    await expect.poll(() => tabs().count()).toBe(1)
    await app.clickMenuItem('toggle-terminal')
    await expect.poll(bottomHeight).toBeGreaterThan(100)
    await shows('ready> ')
    await type('echo back-again')
    await shows('\nback-again\n')
  }, 60_000)

  it('finds text with ⌘F, from the latest match back', async () => {
    await type('echo needle-one; echo hay; echo needle-two')
    await shows('\nneedle-two\n')
    await page.keyboard.press('Meta+f')
    const field = panel().getByRole('textbox', { name: 'Find in terminal' })
    await field.waitFor()
    await page.keyboard.type('NEEDLE-')
    const selection = () =>
      panel()
        .getByTestId('terminal')
        .evaluate(
          (element) =>
            (element as Element & { terminalSelection?: () => string }).terminalSelection?.() ?? '',
        )
    await expect.poll(selection).toBe('needle-')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'terminal-find.png'),
    })
    await field.fill('needle-one')
    await expect.poll(selection).toBe('needle-one')
    // Matched whatever the capitals, and onwards from there.
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Enter')
    await expect.poll(selection).toBe('needle-one')
    await field.fill('no such thing')
    await panel().getByText('No matches').waitFor()
    await page.keyboard.press('Escape')
    await field.waitFor({ state: 'detached' })
    // The keyboard is back in the shell.
    await type('echo found-it')
    await shows('\nfound-it\n')
  }, 60_000)

  it('opens and closes tabs with ⌘T and ⌘W while the keyboard is in the terminal', async () => {
    await page.keyboard.press('Meta+t')
    await expect.poll(() => tabs().count()).toBe(2)
    await shows('ready> ')
    await type('echo in-the-second')
    await shows('\nin-the-second\n')
    await page.keyboard.press('Meta+t')
    await expect.poll(() => tabs().count()).toBe(3)
    await shows('ready> ')
    await page.keyboard.press('Meta+w')
    await expect.poll(() => tabs().count()).toBe(2)
    // The one before it has the keyboard; a busy one asks first.
    await shows('in-the-second')
    await type('sleep 30')
    await expect.poll(() => tabs().last().textContent()).toBe('sleep')
    await page.keyboard.press('Meta+w')
    await page.getByRole('dialog').getByRole('button', { name: 'Close terminal' }).click()
    await expect.poll(() => tabs().count()).toBe(1)
    await shows('found-it')
    await type('echo still-typing')
    await shows('\nstill-typing\n')
  }, 60_000)

  it('moves to the main area and back with ⌥⌘T, keeping the shell', async () => {
    const width = () =>
      panel()
        .getByTestId('terminal')
        .evaluate((element) => element.getBoundingClientRect().width)
    const beside = await width()
    await app.clickMenuItem('toggle-big-terminal')
    await page.getByRole('tab', { name: 'Big terminal', selected: true }).waitFor()
    await page.getByText('The terminals are in the main area.').waitFor()
    await shows('still-typing')
    await expect.poll(width).toBeGreaterThan(beside * 1.5)
    expect(await panel().getByRole('button', { name: 'Hide terminals' }).count()).toBe(0)
    await type('echo "wide $(tput cols)"')
    await shows(/\nwide \d+\n/)
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'big-terminal.png'),
    })
    // Another tab, and ⌘J back to it.
    await page.locator('[role="tab"][data-chat]').first().click()
    await panel().waitFor({ state: 'hidden' })
    await app.clickMenuItem('toggle-terminal')
    await panel().waitFor()
    await type('echo back-in-big')
    await shows('\nback-in-big\n')
    await app.clickMenuItem('toggle-big-terminal')
    await expect.poll(width).toBeLessThan(beside * 1.2)
    await shows('back-in-big')
    expect(await page.getByRole('tab', { name: 'Big terminal' }).count()).toBe(0)
    await type('echo small-again')
    await shows('\nsmall-again\n')
  }, 60_000)

  it('offers the local server a command started, in the preview or the browser', async () => {
    const port = 30_000 + (process.pid % 10_000)
    const url = `http://localhost:${port}/`
    await type(`/usr/bin/nc -lk 127.0.0.1 ${port}`)
    const chip = panel().getByRole('button', { name: `localhost:${port}` })
    await chip.waitFor({ timeout: 15_000 })
    // ⌘-click: the browser.
    await chip.click({ modifiers: ['Meta'] })
    await expect.poll(() => app.opened()).toEqual([url])
    // ⇧⌘B and a click: the preview, one tab for the one address.
    const address = page
      .getByRole('region', { name: 'Preview' })
      .getByRole('textbox', { name: 'Address' })
    await app.clickMenuItem('open-localhost')
    await expect.poll(() => address.inputValue()).toBe(url)
    await page.locator('[role="tab"][data-chat]').first().click()
    await chip.click()
    await expect.poll(() => address.inputValue()).toBe(url)
    expect(await page.getByRole('button', { name: /^Close preview/ }).count()).toBe(1)
    await page.getByRole('button', { name: /^Close preview/ }).click()
    await panel().getByTestId('terminal').click()
    await page.keyboard.press('Control+c')
    await chip.waitFor({ state: 'detached', timeout: 15_000 })
  }, 60_000)

  it('brings the history back after the app restarts, with a new shell', async () => {
    await type('echo said-before-quitting')
    await shows('\nsaid-before-quitting\n')
    // Quit at once: the history is saved on the way out.
    await app.close()
    await launch()
    await openWorkspace()
    await shows('said-before-quitting')
    await shows(/Restored\. The earlier shell ended[\s\S]*ready> /)
    await panel().getByTestId('terminal').click()
    await type('echo new-shell')
    await shows('\nnew-shell\n')
    expect(violations).toEqual([])
  }, 90_000)

  it('keeps colours, still within the policy, where there’s no WebGL', async () => {
    await app.close()
    await launch(['--disable-gpu', '--disable-software-rasterizer'])
    await openWorkspace()
    await shows('ready> ')
    await panel().getByTestId('terminal').click()
    await type("printf '\\033[38;2;255;120;60mscarlet\\033[0m\\n'")
    await shows('\nscarlet\n')
    // Drawn as elements rather than on a canvas, with the colour set on them.
    const word = panel()
      .locator('.xterm-rows span', { hasText: /^scarlet$/ })
      .first()
    await expect
      .poll(() => word.evaluate((element) => (element as HTMLElement).style.color))
      .not.toBe('')
    expect(violations).toEqual([])
  }, 90_000)
})
