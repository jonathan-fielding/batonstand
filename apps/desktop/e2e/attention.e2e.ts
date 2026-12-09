import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Announcement, launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a recorded Claude session: a notification fires
 * only when the window isn't focused on that chat. Nothing is really shown or played: the app
 * records what it would announce, and the test says whether the window has the focus.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-attention-')))
const names: string[] = []

beforeAll(async () => {
  const repo = join(fixtures, 'bell')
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
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  // The tests find workspaces by name, which a renamed branch would change.
  await page.evaluate(() =>
    window.api.invoke('settings.set', { key: 'git.autoRenameBranches', value: false }),
  )
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  for (let count = 1; count <= 2; count++) {
    await page.locator('[data-repo="bell"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in bell' }).click()
    await page
      .locator('[data-repo="bell"] [data-state="ready"]')
      .nth(count - 1)
      .waitFor({ timeout: 20_000 })
  }
  for (const row of await page.locator('[data-repo="bell"] [data-workspace]').all()) {
    names.push((await row.getAttribute('data-workspace')) as string)
  }
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const row = (name: string) => page.locator(`[data-workspace="${name}"]`)
const open = async (name: string) => {
  await row(name).locator('button[data-row]').click()
  await page.getByRole('region', { name: `Workspace ${name}` }).waitFor()
}
const transcript = () => page.getByTestId('transcript')
const turns = () => transcript().getByTestId('turn-meta').count()
const heading = () =>
  page
    .getByRole('region', { name: /^Workspace / })
    .locator('h1')
    .textContent()

/** What's been announced since `from`, without the dock badge. */
const since = async (from: number) =>
  (await app.attention()).slice(from).filter((a) => a.type !== 'badge')
const mark = async () => (await app.attention()).length
const badge = async () =>
  (await app.attention()).filter((a) => a.type === 'badge').at(-1) as
    | Extract<Announcement, { type: 'badge' }>
    | undefined

async function send(text: string) {
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => transcript().getByTestId('user-message').allTextContents())
    .toContain(text)
}

/** Waits for the workspace's turn to have ended, wherever the window is looking. */
const finished = (name: string) =>
  expect.poll(() => row(name).getAttribute('data-status'), { timeout: 20_000 }).not.toBe('working')
const settle = () => new Promise((resolve) => setTimeout(resolve, 500))
const announcement = (name: string): Announcement[] => [
  { type: 'notification', title: `bell · ${name}`, body: 'Claude has finished.' },
  { type: 'sound', sound: 'chime' },
]

describe('notifications, end to end in the packaged app', () => {
  it('are silent for the chat the focused window shows', async () => {
    const [first] = names as [string]
    await open(first)
    await page.locator('[role="tab"][data-chat]').first().click()
    const from = await mark()
    await send('watching')
    await expect.poll(turns, { timeout: 20_000 }).toBe(1)
    await finished(first)
    await settle()
    expect(await since(from)).toEqual([])
  }, 60_000)

  it('stay silent after something tried to take the window to another page', async () => {
    const [first] = names as [string]
    const sessionId = await page
      .locator('[role="tab"][data-chat]')
      .first()
      .getAttribute('data-chat')
    // As a stray link would: it opens in the browser, and the window stays as it was.
    await page.evaluate(() => {
      location.href = 'https://example.com/'
    })
    await expect.poll(() => app.opened()).toContain('https://example.com/')
    const from = await mark()
    const before = await turns()
    // Not typed: the driver would wait for the page that isn't coming.
    await page.evaluate(
      (id) => window.api.invoke('sessions.send', { sessionId: id, message: 'still watching' }),
      sessionId ?? '',
    )
    await expect.poll(turns, { timeout: 20_000 }).toBe(before + 1)
    await finished(first)
    await settle()
    const said = await since(from)
    expect(app.output()).toMatch(/\[attention\] chat \w{8}: on screen, silent \(window focused/)
    // A fresh page for the driver.
    await page.reload()
    await open(first)
    expect(said).toEqual([])
  }, 60_000)

  it('fire when the window isn’t focused', async () => {
    const [first] = names as [string]
    await app.setFocused(false)
    const from = await mark()
    await send('gone for coffee')
    await expect.poll(() => since(from), { timeout: 20_000 }).toEqual(announcement(first))
    await settle()
    expect(await since(from)).toEqual(announcement(first))
    await app.setFocused(true)
  }, 60_000)

  it('fire when the focused window shows something else, and count on the dock', async () => {
    const [first, second] = names as [string, string]
    let from = await mark()
    await send('elsewhere')
    await open(second)
    await expect.poll(() => since(from), { timeout: 20_000 }).toEqual(announcement(first))
    await expect.poll(() => row(first).getAttribute('data-status')).toBe('unread')
    await expect.poll(async () => (await badge())?.count).toBe(1)

    // ⌥⌘L goes there, which reads it.
    await app.clickMenuItem('next-attention')
    await expect.poll(heading).toBe(first)
    await expect.poll(async () => (await badge())?.count).toBe(0)

    // The same workspace, but its log rather than its chat.
    from = await mark()
    await send('reading the log')
    await page.getByRole('button', { name: 'Logs' }).click()
    await page.getByRole('menuitem', { name: 'Setup log' }).click()
    await expect.poll(() => since(from), { timeout: 20_000 }).toEqual(announcement(first))
    await page.locator('[role="tab"][data-chat]').first().click()
  }, 90_000)

  it('keeps the Mac awake for a turn, once asked to', async () => {
    const [first] = names as [string]
    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    const toggle = page.getByLabel('Caffeinate while agents are running')
    await toggle.click()
    await open(first)
    expect(app.output()).not.toContain('[power]')
    await send('stay up')
    await expect
      .poll(() => app.output(), { timeout: 20_000 })
      .toMatch(/\[power\] keeping the Mac awake[\s\S]*\[power\] letting the Mac sleep/)
    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await toggle.click()
    await open(first)
  }, 60_000)

  it('follow the settings', async () => {
    const [first] = names as [string]
    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Notifications' }).click()
    await page.getByLabel('Agent notifications').click()
    let from = await mark()
    await page.getByLabel('Completion sound').selectOption('knock')
    // Choosing one plays it.
    await expect.poll(() => since(from)).toEqual([{ type: 'sound', sound: 'knock' }])
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? app.userData, 'notification-settings.png'),
    })
    await open(first)
    await app.setFocused(false)
    from = await mark()
    await send('quietly')
    await expect
      .poll(() => since(from), { timeout: 20_000 })
      .toEqual([{ type: 'sound', sound: 'knock' }])

    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Notifications' }).click()
    await page.getByLabel('Completion sound').selectOption('none')
    await open(first)
    from = await mark()
    await send('silently')
    await finished(first)
    await settle()
    expect(await since(from)).toEqual([])
  }, 90_000)
})
