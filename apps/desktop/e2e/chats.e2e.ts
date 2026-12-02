import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Chat tabs in the packaged debug build, with a recorded Claude session:
 * several chats in a workspace, their tabs, drafts and news, closing, reopening and forking.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-chats-')))
const userData = join(fixtures, 'user-data')

const launch = async () => {
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'loom')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ])
  git('init', '--quiet', '--initial-branch', 'main')
  git('commit', '--quiet', '--allow-empty', '-m', 'x')
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  await page.locator('[data-repo="loom"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await openWorkspace()
  // A workspace just made shows its log until a tab is chosen.
  await page.locator('[role="tab"][data-chat]').click()
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const tabs = () => page.locator('[role="tab"][data-chat]')
const tab = (index: number) => tabs().nth(index)
const selected = () =>
  tabs().evaluateAll((all) => all.findIndex((t) => t.getAttribute('aria-selected') === 'true'))
const transcript = () => page.getByTestId('transcript')
const messages = () => transcript().getByTestId('user-message').allTextContents()
const turns = () => transcript().getByTestId('turn-meta').count()
const composer = () => page.getByRole('textbox', { name: 'Message' })
const draft = async () => (await composer().textContent())?.trim()

async function type(text: string) {
  await composer().click()
  await page.keyboard.type(text)
}
async function send(text: string) {
  await type(text)
  await page.keyboard.press('Enter')
  await expect.poll(messages).toContain(text)
}

describe('chat tabs, end to end in the packaged app', () => {
  it('starts with one tab, and ⌘T there opens a second beside it', async () => {
    await expect.poll(() => tabs().allTextContents()).toEqual(['Chat'])
    // ⌘T here makes the "Chat" tab a chat, keeping what's typed, and opens a new one beside it.
    await type('Plant the beans')
    await app.clickMenuItem('new-chat')
    await expect.poll(() => tabs().count()).toBe(2)
    await expect.poll(selected).toBe(1)
    expect(await tab(0).getAttribute('data-chat')).not.toBe('')
    await expect.poll(draft).toBe('')
    await tab(0).click()
    await expect.poll(draft).toBe('Plant the beans')
    await composer().click()
    await page.keyboard.press('Enter')
    await expect.poll(messages).toContain('Plant the beans')
    await expect.poll(turns, { timeout: 20_000 }).toBe(1)
    await expect
      .poll(() => page.getByTestId('session-title').textContent(), { timeout: 10_000 })
      .toContain('Plant')
    // The empty one just goes.
    await page.getByRole('button', { name: 'Close New chat' }).click()
    await expect.poll(() => tabs().count()).toBe(1)
  }, 60_000)

  it('opens a new chat with ⌘T, each keeping its own draft', async () => {
    await type('half a thought')
    await app.clickMenuItem('new-chat')
    await expect.poll(() => tabs().count()).toBe(2)
    await expect.poll(selected).toBe(1)
    expect(await tab(1).textContent()).toBe('New chat')
    await expect.poll(draft).toBe('')
    expect(await messages()).toEqual([])
    // The keyboard is in its message box.
    await page.keyboard.type('another idea')
    await expect.poll(draft).toBe('another idea')
    await tab(0).click()
    await expect.poll(draft).toBe('half a thought')
    await expect.poll(messages).toEqual(['Plant the beans'])
    await app.clickMenuItem('next-tab')
    await expect.poll(selected).toBe(1)
    await expect.poll(draft).toBe('another idea')
    await app.clickMenuItem('previous-tab')
    await expect.poll(selected).toBe(0)
  }, 60_000)

  it('shows and announces a reply in a chat that isn’t on screen', async () => {
    await tab(1).click()
    await composer().click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    const before = (await app.attention()).length
    await send('Water the peas')
    await tab(0).click()
    await expect.poll(() => tab(1).getAttribute('data-state'), { timeout: 20_000 }).toBe('unread')
    await expect
      .poll(async () => (await app.attention()).slice(before).map((a) => a.type))
      .toContain('notification')
    // ⌥⌘L goes to it, which reads it.
    await app.clickMenuItem('next-attention')
    await expect.poll(selected).toBe(1)
    await expect.poll(() => tab(1).getAttribute('data-state')).toBeNull()
    await expect.poll(messages).toEqual(['Water the peas'])
  }, 60_000)

  it('closes a tab with ⌘W and reopens it with ⇧⌘T', async () => {
    const name = await tab(1).textContent()
    await app.clickMenuItem('close-tab')
    await expect.poll(() => tabs().count()).toBe(1)
    await expect.poll(messages).toEqual(['Plant the beans'])
    await app.clickMenuItem('reopen-tab')
    await expect.poll(() => tabs().count()).toBe(2)
    await expect.poll(selected).toBe(1)
    expect(await tab(1).textContent()).toBe(name)
    await expect.poll(messages).toEqual(['Water the peas'])

    // An empty one just goes: there is nothing to reopen.
    await page.getByRole('button', { name: 'New chat' }).click()
    await expect.poll(() => tabs().count()).toBe(3)
    await page.getByRole('button', { name: 'Close New chat' }).click()
    await expect.poll(() => tabs().count()).toBe(2)
    await app.clickMenuItem('reopen-tab')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await tabs().count()).toBe(2)
  }, 60_000)

  it('forks a chat into a new tab with its transcript attached', async () => {
    await tab(0).click()
    await expect.poll(draft).toBe('half a thought')
    await app.clickMenuItem('fork-chat')
    await expect.poll(() => tabs().count()).toBe(3)
    await expect.poll(selected).toBe(2)
    await expect.poll(() => tab(2).textContent()).toContain('Fork of Plant')
    expect(await messages()).toEqual([])
    // What was being typed comes along, with the transcript, unsent.
    await expect.poll(draft).toBe('half a thought')
    const chip = page.getByTestId('composer-attachment')
    await expect.poll(() => chip.textContent()).toContain('Transcript of Plant')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'chat-tabs.png'),
    })
    await page.getByRole('button', { name: 'Send' }).click()
    await transcript().getByTestId('attachment').waitFor({ timeout: 20_000 })
    await expect.poll(turns, { timeout: 20_000 }).toBe(1)

    // And from the end of a turn.
    await tab(0).click()
    await transcript().getByTestId('turn-meta').first().hover()
    await transcript().getByRole('button', { name: 'Fork to new tab' }).first().click()
    await expect.poll(() => tabs().count()).toBe(4)
    await expect.poll(selected).toBe(3)
  }, 60_000)

  it('asks before closing a chat that’s working', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByLabel('Ask before tool calls').click()
    await expect.poll(() => page.getByLabel('Ask before tool calls').isChecked()).toBe(true)
    await openWorkspace()
    await app.clickMenuItem('new-chat')
    await expect.poll(() => tabs().count()).toBe(5)
    // The recording's first turn runs a command, which waits for approval.
    await send('Create hello.txt')
    await page.getByTestId('approval').waitFor({ timeout: 15_000 })
    await expect.poll(() => tab(4).getAttribute('data-state')).toBe('waiting')
    await app.clickMenuItem('close-tab')
    const dialog = page.getByRole('dialog', { name: 'Close this chat?' })
    await dialog.waitFor()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(await tabs().count()).toBe(5)
    await app.clickMenuItem('close-tab')
    await dialog.getByRole('button', { name: 'Stop and close' }).click()
    await expect.poll(() => tabs().count()).toBe(4)
    await app.clickMenuItem('reopen-tab')
    await expect.poll(() => tabs().count()).toBe(5)
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('idle')
    expect(await page.getByTestId('approval').count()).toBe(0)
  }, 60_000)

  it('keeps the tabs, and the one on screen, over a restart', async () => {
    await tab(1).click()
    const names = await tabs().allTextContents()
    await app.close()
    await launch()
    await openWorkspace()
    await expect.poll(() => tabs().allTextContents(), { timeout: 20_000 }).toEqual(names)
    await expect.poll(selected).toBe(1)
    await expect.poll(messages).toEqual(['Water the peas'])
  }, 90_000)

  it('closes the window with ⌘W where there are no tabs', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Notifications' }).waitFor()
    await app.clickMenuItem('close-tab')
    await expect.poll(() => page.isClosed()).toBe(true)
  }, 30_000)
})
