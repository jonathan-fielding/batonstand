import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StoredSessionEvent } from '@batonstand/protocol'
import { layoutTranscript } from '@batonstand/ui/transcript/grouping'
import { buildTranscript } from '@batonstand/ui/transcript/model'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

/** The recorded Claude session the debug build replays instead of starting Claude Code. */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-sessions-')))

beforeAll(async () => {
  const repo = join(fixtures, 'notes')
  mkdirSync(repo)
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
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="notes"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in notes' }).click()
  const row = page.locator('[data-repo="notes"] [data-state="ready"]')
  await row.waitFor({ timeout: 20_000 })
  await row.locator('button[data-row]').click()
  await page.locator('[role="tab"][data-chat]').first().click()
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')

/**
 * What the window holds: how many events and the last index (the feed keeps indexes strictly
 * increasing, so count = last + 1 means no gaps or repeats), and the transcript items shown.
 */
async function held() {
  return {
    count: Number(await transcript().getAttribute('data-event-count')),
    last: Number(await transcript().getAttribute('data-last-index')),
    items: await transcript()
      .locator('li[data-key]')
      .evaluateAll((items) => items.map((item) => (item as HTMLElement).dataset.key)),
  }
}

/** The same, from the database: the stored events, and the transcript they make. */
function stored() {
  const rows = JSON.parse(
    execFileSync(
      '/usr/bin/sqlite3',
      [
        '-readonly',
        '-json',
        join(app.userData, 'batonstand.db'),
        'select session_index, event_id, event_type, content, received_at, reverted_at from session_events order by session_index',
      ],
      { encoding: 'utf8' },
    ) || '[]',
  ) as Record<string, string | number | null>[]
  const events = rows.map(
    (row) =>
      ({
        ...JSON.parse(String(row.content)),
        type: row.event_type,
        eventId: row.event_id,
        sessionIndex: row.session_index,
        receivedAt: row.received_at,
        revertedAt: row.reverted_at,
      }) as StoredSessionEvent,
  )
  return {
    count: events.length,
    last: events.at(-1)?.sessionIndex ?? -1,
    items: layoutTranscript(buildTranscript(events)).map((node) => node.key),
  }
}

async function expectInSync() {
  const window = await held()
  expect(window.count).toBe(window.last + 1)
  expect(window).toEqual(stored())
  return window
}

async function send(message: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(message)
  await page.getByRole('button', { name: 'Send' }).click()
}

describe('session events, end to end in the packaged app', () => {
  it('streams a turn into the transcript', async () => {
    await send('Create hello.txt')
    // The turn has ended once its time row shows (the status is already idle before it starts).
    await transcript().getByTestId('turn-meta').waitFor({ timeout: 20_000 })
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('idle')
    expect(await transcript().getByTestId('user-message').textContent()).toBe('Create hello.txt')
    // The recorded turn: a Bash card with its result, then Claude's reply and the turn's time.
    const bash = transcript().locator('[data-tool="Bash"]')
    expect(await bash.textContent()).toContain('Create hello.txt with the required line')
    await bash.getByRole('button').click()
    expect(await bash.textContent()).toContain('> hello from Batonstand')
    expect(await transcript().getByTestId('assistant-message').textContent()).toBe('Done.')
    expect(await transcript().getByTestId('turn-meta').count()).toBe(1)
    await expectInSync()
  })

  it('shows no gaps or duplicates after the backend restarts mid-turn', async () => {
    const before = (await held()).count
    await send('Do it again')
    // Mid-turn: some of the new turn's events are in, the turn hasn't ended.
    await expect
      .poll(async () => (await held()).count, { timeout: 10_000 })
      .toBeGreaterThan(before + 2)
    expect(await transcript().getAttribute('data-status')).toBe('running')
    process.kill(await backendPid(page), 'SIGKILL')

    await expect
      .poll(() => transcript().getAttribute('data-connected'), { timeout: 15_000 })
      .toBe('false')
    await expect
      .poll(() => transcript().getAttribute('data-connected'), { timeout: 15_000 })
      .toBe('true')
    await expect
      .poll(() => transcript().getAttribute('data-status'), { timeout: 15_000 })
      .toBe('idle')

    // What was missed follows the status, and is drawn a moment later.
    expect(await transcript().getByRole('alert').textContent()).toContain(
      'backend restarted during this turn',
    )
    await expectInSync()
  })

  /** How far the chat's view is from its top and from its end. */
  const view = () =>
    transcript().evaluate((chat) => ({
      top: chat.scrollTop,
      below: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight),
      overflow: chat.scrollHeight - chat.clientHeight,
    }))
  const scrollTo = (top: number) =>
    transcript().evaluate((chat, top) => {
      chat.scrollTop = top
    }, top)
  const finished = async (turns: number) => {
    await expect
      .poll(() => transcript().getByTestId('turn-meta').count(), { timeout: 20_000 })
      .toBe(turns)
    await expect
      .poll(() => transcript().getAttribute('data-status'), { timeout: 20_000 })
      .toBe('idle')
  }
  const turns = () => transcript().getByTestId('turn-meta').count()

  it('follows the newest message, unless the reader has scrolled up', async () => {
    // Enough turns to fill the view several times over.
    for (let n = 0; n < 4; n++) {
      const before = await turns()
      await send(`Turn ${n}\nwith\nseveral\nlines\nof\nits\nown`)
      await finished(before + 1)
    }
    expect((await view()).overflow).toBeGreaterThan(200)
    await expect.poll(async () => (await view()).below).toBeLessThanOrEqual(8)

    // Scrolled up while a reply arrives: left where the reader is.
    let before = await turns()
    await send('Stay put')
    await scrollTo(0)
    await finished(before + 1)
    expect((await view()).top).toBe(0)

    // Sending goes back to the end, and what follows is followed.
    before = await turns()
    await send('Back to the end')
    await finished(before + 1)
    await expect.poll(async () => (await view()).below).toBeLessThanOrEqual(8)

    // So does scrolling there by hand.
    before = await turns()
    await send('Away and back')
    await scrollTo(0)
    await scrollTo(1_000_000)
    await finished(before + 1)
    await expect.poll(async () => (await view()).below).toBeLessThanOrEqual(8)
  }, 90_000)

  it('opens a chat at its newest message', async () => {
    await scrollTo(0)
    await app.clickMenuItem('open-settings')
    await transcript().waitFor({ state: 'detached' })
    await page.locator('[data-repo="notes"] [data-state="ready"] button[data-row]').click()
    await expect.poll(async () => (await view()).overflow).toBeGreaterThan(200)
    await expect.poll(async () => (await view()).below).toBeLessThanOrEqual(8)
  })

  it('keeps working after the restart', async () => {
    const before = (await held()).count
    await send('One more time')
    await expect
      .poll(() => transcript().getAttribute('data-status'), { timeout: 10_000 })
      .toBe('running')
    await expect
      .poll(() => transcript().getAttribute('data-status'), { timeout: 20_000 })
      .toBe('idle')
    expect((await expectInSync()).count).toBeGreaterThan(before)
  })

  it('leaves a card opened at the end where it can be read', async () => {
    // Last: `expectInSync` reads one chat. A chat of its own, so that one card is all that
    // opens: replayed turns share its id.
    await app.clickMenuItem('new-chat')
    await expect.poll(turns).toBe(0)
    await send(Array.from({ length: 40 }, (_, n) => `Line ${n}`).join('\n'))
    await finished(1)
    const card = transcript().locator('[data-tool="Bash"]')
    const header = card.getByRole('button').first()
    // The first test opened it, which is remembered.
    if ((await header.getAttribute('aria-expanded')) === 'true') await header.click()
    await scrollTo(1_000_000)
    await expect.poll(async () => (await view()).below).toBeLessThanOrEqual(8)
    const was = (await header.boundingBox())?.y ?? 0
    await header.click()
    await expect.poll(() => card.textContent()).toContain('> hello from Batonstand')
    // Not scrolled on past it.
    await expect.poll(async () => (await view()).below).toBeGreaterThan(8)
    expect(Math.abs(((await header.boundingBox())?.y ?? 0) - was)).toBeLessThan(2)
    await header.click()
  })
})
