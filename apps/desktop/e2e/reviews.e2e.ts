import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
 * In the packaged debug build, with a recorded Claude session: comments on diff
 * lines, with a suggestion and a reply, survive a restart, follow their lines, and go to the
 * agent as a review attachment.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
let workspace: string
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-reviews-')))
const userData = join(fixtures, 'user-data')
const violations: string[] = []

const numbered = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `export const value${i + 1} = ${i + 1}`).join('\n')}\n`
const changed = numbered(40)
  .replace('value10 = 10', 'value10 = 100')
  .replace('value30 = 30', 'value30 = 300')

const launch = async () => {
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="forge"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'forge')
  mkdirSync(repo)
  writeFileSync(join(repo, 'app.ts'), numbered(40))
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
  git('add', '.')
  git('commit', '--quiet', '-m', 'x')
  await launch()
  // A small screen, as CI's: what's below the fold has to be scrolled to.
  await page.setViewportSize({ width: 1024, height: 640 })
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="forge"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in forge' }).click()
  await page.locator('[data-repo="forge"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  const listed = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
  if (!listed.ok) throw new Error(listed.error.message)
  workspace = listed.value.workspaces[0]?.directoryPath as string
  writeFileSync(join(workspace, 'app.ts'), changed)
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const changes = () => page.getByRole('region', { name: 'Diff', exact: true })
const comments = () => page.getByRole('region', { name: 'Review comments' })
const diff = () => page.getByTestId('file-diff')
const thread = (label: string) => page.getByRole('article', { name: `Comment on app.ts, ${label}` })
const gutter = (name: string) => diff().getByRole('button', { name, exact: true })
const editor = (name: string) => page.getByRole('textbox', { name, exact: true })

describe('review comments, end to end in the packaged app', () => {
  it('comments on a line, and on several dragged across, with a suggestion', async () => {
    await openWorkspace()
    await changes().locator('button[data-path="app.ts"]').click({ timeout: 20_000 })
    await gutter('Comment on line 10').click()
    await editor('Comment').fill('Why a hundred?')
    await page.keyboard.press('Meta+Enter')
    await thread('line 10').waitFor()
    // Under its line.
    const line = await diff().locator('[data-change="added"]').first().boundingBox()
    const card = await thread('line 10').boundingBox()
    expect(card?.y ?? 0).toBeGreaterThan(line?.y ?? 0)

    // Dragged from 30 down to 31.
    // Both in view: on a small screen they may be below the fold.
    await gutter('Comment on line 30').scrollIntoViewIfNeeded()
    await gutter('Comment on line 31').scrollIntoViewIfNeeded()
    const from = await gutter('Comment on line 30').boundingBox()
    const to = await gutter('Comment on line 31').boundingBox()
    if (!from || !to) throw new Error('no line numbers')
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 })
    await page.mouse.up()
    expect(await diff().locator('[data-selected]').count()).toBe(2)
    await page.getByRole('button', { name: 'Add suggestion' }).click()
    const text = await editor('Comment').inputValue()
    expect(text).toBe('```suggestion\nexport const value30 = 300\nexport const value31 = 31\n```')
    await editor('Comment').fill(`Name it.\n\n${text.replace('value30 =', 'limit =')}`)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    const second = thread('lines 30–31')
    await second.getByTestId('suggestion').waitFor()
    expect(
      await second.getByTestId('suggestion').locator('[data-change="added"]').textContent(),
    ).toContain('limit = 300')

    // Removed lines too, side by side.
    await page.getByRole('button', { name: 'Side by side' }).click()
    await gutter('Comment on old line 30').click()
    await editor('Comment').fill('This was fine.')
    await page.keyboard.press('Meta+Enter')
    await thread('line 30').waitFor()
    await page.getByRole('button', { name: 'Inline' }).click()
    await expect.poll(() => comments().getByRole('listitem').count()).toBe(3)
    await expect
      .poll(() => changes().locator('button[data-path="app.ts"]').textContent())
      .toContain('3comments')
  }, 60_000)

  it('replies, resolves, and steps through them with ⌥⌘J and ⌥⌘K', async () => {
    await thread('line 10').getByRole('button', { name: 'Reply' }).click()
    await editor('Reply').fill('It was ten before.')
    await page.keyboard.press('Meta+Enter')
    await expect.poll(() => thread('line 10').getByTestId('review-comment').count()).toBe(2)
    // The one on the removed line is settled.
    await thread('line 30').getByRole('button', { name: 'Resolve' }).click()
    await expect.poll(() => comments().getByRole('listitem').count()).toBe(2)

    await page.locator('[role="tab"][data-chat]').first().click()
    const inView = (label: string) =>
      expect
        .poll(
          () =>
            page.getByTestId('diff-scroll').evaluate((scroller, name) => {
              const card = scroller.querySelector(`[aria-label="${name}"]`)
              if (!card) return false
              const outer = scroller.getBoundingClientRect()
              const inner = card.getBoundingClientRect()
              return inner.top >= outer.top - 1 && inner.top < outer.bottom
            }, `Comment on app.ts, ${label}`),
          { timeout: 10_000 },
        )
        .toBe(true)
    await app.clickMenuItem('next-comment')
    await inView('line 10')
    await app.clickMenuItem('next-comment')
    await inView('lines 30–31')
    await app.clickMenuItem('next-comment')
    await inView('line 10')
    await app.clickMenuItem('previous-comment')
    await inView('lines 30–31')
  }, 60_000)

  it('keeps them over a restart, following their lines as the file changes', async () => {
    await app.close()
    await launch()
    await openWorkspace()
    await expect
      .poll(() => comments().getByRole('listitem').allTextContents(), { timeout: 20_000 })
      .toEqual([expect.stringContaining('app.ts:10'), expect.stringContaining('app.ts:30')])

    // Two lines above, and line 10 rewritten.
    writeFileSync(
      join(workspace, 'app.ts'),
      `// one\n// two\n${changed.replace('value10 = 100', 'value10 = 1000')}`,
    )
    await expect
      .poll(() => comments().getByRole('listitem').allTextContents(), { timeout: 20_000 })
      .toEqual([
        expect.stringMatching(/app\.ts:10.*Outdated/),
        expect.stringContaining('app.ts:32'),
      ])
    await comments()
      .getByRole('button', { name: /app\.ts:10/ })
      .click()
    const outdated = page.getByRole('region', { name: 'Comments on lines not shown' })
    await outdated.getByText('Outdated').waitFor()
    expect(await outdated.textContent()).toContain('export const value10 = 100')
    await thread('lines 32–33').waitFor()
  }, 90_000)

  it('sends them to the agent as a review attachment', async () => {
    await comments().getByRole('button', { name: 'Add to chat (2)' }).click()
    const chip = page.getByTestId('composer-attachment')
    expect(await chip.textContent()).toContain('Review comments · 2')
    // With nothing typed, a standard request goes with them.
    await page.getByRole('button', { name: 'Send' }).click()
    const message = page.getByTestId('transcript').getByTestId('user-message')
    await expect
      .poll(() => message.allTextContents(), { timeout: 20_000 })
      .toEqual(['Please address these review comments.'])
    await page.getByTestId('transcript').getByTestId('attachment').waitFor()
    await chip.waitFor({ state: 'detached' })

    const folder = join(workspace, '.context/attachments/comments')
    const [name] = readdirSync(folder)
    const document = readFileSync(join(folder, name as string), 'utf8')
    expect(document).toContain('## app.ts, line 10 (outdated: this code has changed since)')
    expect(document).toContain('Why a hundred?')
    expect(document).toContain('Reply:\n\nIt was ten before.')
    expect(document).toContain('## app.ts, lines 32–33')
    expect(document).toContain('```suggestion\nexport const limit = 300')
    expect(document).not.toContain('This was fine.')
    // Nothing new left to add; the attachment file isn't part of the diff.
    await expect
      .poll(() => comments().getByRole('button', { name: 'Add to chat' }).isDisabled())
      .toBe(true)
    expect(await changes().getByTestId('change-count').textContent()).toBe('1')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'review-chat.png'),
    })
    await comments()
      .getByRole('button', { name: /app\.ts:32/ })
      .click()
    await thread('lines 32–33').getByText('Sent to Claude').waitFor()
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? userData, 'review-diff.png'),
    })
    expect(violations).toEqual([])
  }, 60_000)

  it('puts a suggestion into the file with Apply', async () => {
    // The app won't change files while the chat that was just sent them is still working.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const listed = await window.api.invoke('workspaces.list', {})
            return listed.ok && listed.value.workspaces.every((one) => one.activity === 'idle')
          }),
        { timeout: 20_000 },
      )
      .toBe(true)
    const before = readFileSync(join(workspace, 'app.ts'), 'utf8')
    await thread('lines 32–33').getByRole('button', { name: 'Apply' }).click()
    await expect
      .poll(() => readFileSync(join(workspace, 'app.ts'), 'utf8'), { timeout: 15_000 })
      .toBe(before.replace('value30 = 300', 'limit = 300'))
    // Settled, and shown as such.
    await expect.poll(() => comments().getByRole('listitem').count()).toBe(1)
    await expect
      .poll(() => diff().textContent(), { timeout: 15_000 })
      .toContain('export const limit = 300')
    expect(violations).toEqual([])
  }, 60_000)

  it('asks for an AI review from the Review button, its menu item, or after editing', async () => {
    await app.clickMenuItem('open-settings')
    await page.getByRole('textbox', { name: 'Code review preferences' }).fill('Mind the limits.')
    await page.getByRole('button', { name: 'Save code review preferences' }).click()
    await expect
      .poll(() => page.getByRole('button', { name: 'Save code review preferences' }).isDisabled())
      .toBe(true)
    await openWorkspace()
    await page.locator('[role="tab"][data-chat]').first().click()
    const sent = page.getByTestId('transcript').getByTestId('user-message')
    const ended = page.getByTestId('transcript').getByTestId('turn-meta')
    const message = page.getByRole('textbox', { name: 'Message' })

    // "Edit before sending" fills the message box and sends nothing.
    await changes().getByRole('button', { name: 'Review options' }).click()
    await page.getByRole('menuitem', { name: 'Edit before sending' }).click()
    await expect.poll(() => message.textContent()).toContain('Review the changes in this workspace')
    expect(await message.textContent()).toContain('Mind the limits.')
    expect(await sent.count()).toBe(1)
    await message.click()
    await page.keyboard.press('Meta+a')
    await page.keyboard.press('Backspace')
    await expect.poll(async () => (await message.textContent())?.trim()).toBe('')

    await changes().getByRole('button', { name: 'Review', exact: true }).click()
    await expect.poll(() => sent.count(), { timeout: 20_000 }).toBe(2)
    expect(await sent.last().textContent()).toContain('Review the changes in this workspace')
    expect(await sent.last().textContent()).toContain('Mind the limits.')
    await expect.poll(() => ended.count(), { timeout: 20_000 }).toBe(2)

    // ⇧⌘R.
    await app.clickMenuItem('review')
    await expect.poll(() => sent.count(), { timeout: 20_000 }).toBe(3)
    expect(violations).toEqual([])
  }, 90_000)
})
