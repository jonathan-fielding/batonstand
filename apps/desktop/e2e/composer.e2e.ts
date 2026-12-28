import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build with a recorded Claude session: sending,
 * stopping and sending again work, and a draft survives a restart.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-composer-')))
const userData = join(fixtures, 'user-data')
const env = { BATON_TEST_AGENT_RECORDING: join(fixtures, 'session.json') }

/**
 * The recorded session, its second turn drawn out. As recorded it's over in a second and a
 * half, which a slow Mac can spend before it has queued a message and pressed Stop; this one
 * runs until it's stopped.
 */
function recordSession() {
  const session = JSON.parse(readFileSync(RECORDING, 'utf8'))
  const messages: { subtype?: string }[] = session.turns[1].messages
  const at = messages.findIndex((message) => message.subtype === 'status')
  const waiting = messages[at]
  if (!waiting) throw new Error('The recording’s second turn has no status to repeat.')
  messages.splice(at, 0, ...Array.from({ length: 400 }, () => waiting))
  writeFileSync(env.BATON_TEST_AGENT_RECORDING, JSON.stringify(session))
}

/** Opens the workspace's chat (the sidebar's only workspace). */
async function openChat() {
  const row = page.locator('[data-repo="notes"] [data-state="ready"]')
  await row.waitFor({ timeout: 20_000 })
  await row.locator('button[data-row]').click()
  await page.locator('[role="tab"][data-chat]').first().click()
  await editor().waitFor()
}

beforeAll(async () => {
  const repo = join(fixtures, 'notes')
  mkdirSync(repo)
  mkdirSync(userData)
  recordSession()
  execFileSync('git', ['-C', repo, 'init', '--quiet', '--initial-branch', 'main'])
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  ])
  app = await launchApp({ env, userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="notes"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in notes' }).click()
  await openChat()
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const editor = () => page.getByRole('textbox', { name: 'Message' })
const transcript = () => page.getByTestId('transcript')
const status = () => transcript().getAttribute('data-status')
const turnsEnded = () => transcript().getByTestId('turn-meta').count()
const sqlite = (query: string) =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', join(app.userData, 'batonstand.db'), query], {
    encoding: 'utf8',
  }).trim()

async function pick(option: string) {
  await page.getByRole('button', { name: 'Model and effort' }).click()
  await page.getByRole('menuitemradio', { name: option, exact: true }).click()
}

describe('the composer, end to end in the packaged app', () => {
  it('sends with ↵, with ⇧↵ for a new line, using the chosen model', async () => {
    await pick('Haiku 5.5')
    await pick('Low')
    expect(await page.getByRole('button', { name: 'Model and effort' }).textContent()).toBe(
      'Haiku 5.5 · Low',
    )
    await editor().click()
    await page.keyboard.type('first line')
    await page
      .getByTestId('composer')
      .screenshot({ path: join(import.meta.dirname, 'output/composer.png') })
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('second line')
    await page.keyboard.press('Enter')

    await expect
      .poll(() => transcript().getByTestId('user-message').first().textContent())
      .toBe('first line\nsecond line')
    expect(await editor().textContent()).toBe('')
    await expect.poll(status).toBe('running')
    expect(sqlite('select model from sessions')).toBe('claude-haiku-5-5')
    await transcript().getByTestId('turn-meta').waitFor({ timeout: 20_000 })
    await expect.poll(status).toBe('idle')
    // The first message made the chat, and its message box anew, without an error.
    expect(app.errors()).toEqual([])
  })

  it('stops a running turn; what was queued then waits to be sent', async () => {
    await editor().click()
    await page.keyboard.type('Make another file')
    await page.keyboard.press('Enter')
    await expect.poll(status).toBe('running')
    // ↵ while a turn runs queues the message (the default follow-up behavior). The box is
    // emptied after sending; typing before then loses the first keys.
    await expect.poll(() => editor().textContent()).toBe('')
    await editor().click()
    await page.keyboard.type('not yet')
    await page.keyboard.press('Enter')
    const queued = page.getByRole('region', { name: 'Queued messages' })
    await expect
      .poll(() => queued.getByTestId('queued-message').allTextContents())
      .toEqual(['not yet'])
    expect(await editor().textContent()).toBe('')
    expect(await transcript().getByTestId('user-message').count()).toBe(2)

    await page.getByRole('button', { name: 'Stop' }).click()
    await transcript().getByTestId('stopped').waitFor({ timeout: 10_000 })
    await expect.poll(status).toBe('idle')
    expect(await transcript().getByRole('alert').count()).toBe(0)

    // Stopping doesn't send the queue: it waits for the user.
    expect(await queued.getByTestId('queued-message').count()).toBe(1)
    await queued.getByRole('button', { name: 'Send now' }).click()
    await expect.poll(() => transcript().getByTestId('user-message').count()).toBe(3)
    await expect.poll(() => queued.count()).toBe(0)
    expect(await transcript().getByTestId('user-message').last().textContent()).toBe('not yet')
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(3)
    await expect.poll(status).toBe('idle')
  })

  it('lists the agent’s commands for a `/`, and completes the one chosen', async () => {
    const menu = page.getByRole('listbox', { name: 'Commands' })
    const options = () => menu.getByRole('option').allTextContents()
    await editor().click()
    await page.keyboard.type('/')
    await expect.poll(async () => (await options()).length).toBe(3)
    await page.keyboard.type('comp')
    await expect.poll(async () => (await options()).length).toBe(1)
    await page.keyboard.press('Enter')
    expect(await editor().textContent()).toBe('/compact ')
    await expect.poll(() => menu.count()).toBe(0)
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    // A slash further on is only a slash.
    await page.keyboard.type('and /')
    expect(await menu.count()).toBe(0)
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
  })

  it('asks what a /clear should do, and puts the chat away when told to clear it', async () => {
    const dialog = page.getByRole('dialog', { name: 'Clear this chat?' })
    const messages = () => transcript().getByTestId('user-message').count()
    const before = await messages()
    await editor().click()
    await page.keyboard.type('/clear')
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => editor().textContent()).toBe('/clear')
    expect(await messages()).toBe(before)

    await editor().click()
    await page.keyboard.press('Enter')
    await dialog.getByRole('button', { name: 'Clear this chat' }).click()
    await transcript().getByTestId('cleared').waitFor()
    await expect.poll(messages).toBe(0)
    await page.getByRole('button', { name: 'Show earlier messages' }).click()
    await expect.poll(messages).toBe(before)
    await expect.poll(status, { timeout: 20_000 }).toBe('idle')
  })

  it('keeps an unsent draft and the model choice across a restart', async () => {
    await editor().click()
    await page.keyboard.type('an idea for later')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('with two lines')
    await app.close()

    app = await launchApp({ env, userData })
    page = app.page
    await openChat()
    await expect
      .poll(() => editor().locator('p').allTextContents())
      .toEqual(['an idea for later', 'with two lines'])
    expect(await page.getByRole('button', { name: 'Model and effort' }).textContent()).toBe(
      'Haiku 5.5 · Low',
    )
  })
})
