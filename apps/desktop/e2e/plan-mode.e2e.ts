import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a hand-written plan-and-question session: ⇧Tab
 * turns plan mode on; the plan card approves with ⇧⌘↵ (plan mode then ends) or sends feedback;
 * the question card sends the chosen answer with ⌘↵.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-plan-and-question.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-plan-')))

beforeAll(async () => {
  const repo = join(fixtures, 'barn')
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
  await page.locator('[data-repo="barn"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in barn' }).click()
  const row = page.locator('[data-repo="barn"] [data-state="ready"]')
  await row.waitFor({ timeout: 20_000 })
  await row.locator('button[data-row]').click()
  await page.locator('[role="tab"][data-chat]').first().click()
}, 40_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')
const composer = () => page.getByTestId('composer')
const card = (kind: string) => page.locator(`[data-testid="approval"][data-kind="${kind}"]`)
const turnsEnded = () => transcript().getByTestId('turn-meta').count()
const planCards = () => transcript().locator('[data-tool="ExitPlanMode"]')

async function type(message: string) {
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(message)
}

describe('plan mode and questions, end to end in the packaged app', () => {
  it('⇧Tab plans; ⇧⌘↵ approves the plan and plan mode ends', async () => {
    await type('Add a greeting file')
    await page.keyboard.press('Shift+Tab')
    expect(await composer().getAttribute('data-plan-mode')).toBe('true')
    expect(await page.getByRole('button', { name: 'Plan' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    await page.keyboard.press('Enter')

    await card('plan').waitFor({ timeout: 15_000 })
    expect(await card('plan').textContent()).toContain('Plan: add a greeting file')
    expect(await planCards().first().textContent()).toContain('Awaiting approval')
    await expect.poll(() => transcript().getAttribute('data-status')).toBe('waiting_for_user')
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-kind')))
      .toBe('plan')
    await page.keyboard.press('Meta+Shift+Enter')

    await expect.poll(() => card('plan').count()).toBe(0)
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(1)
    expect(await planCards().first().textContent()).toContain('Approved')
    expect(await transcript().textContent()).toContain('Created `hello.txt`'.replaceAll('`', ''))
    expect(await composer().getAttribute('data-plan-mode')).toBeNull()
  })

  it('answers a question with ⌘↵', async () => {
    await type('Ask me which greeting to use')
    await page.keyboard.press('Enter')
    await card('question').waitFor({ timeout: 15_000 })
    expect(await card('question').textContent()).toContain(
      'Which greeting should the file contain?',
    )
    const answer = card('question').getByRole('button', { name: /^Answer/ })
    expect(await answer.isDisabled()).toBe(true)
    await card('question')
      .getByRole('radio', { name: /^hello/ })
      .check()
    await card('question').focus()
    await page.keyboard.press('Meta+Enter')
    await expect.poll(() => card('question').count()).toBe(0)
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(2)
    const userInput = transcript().locator('[data-tool="AskUserQuestion"]')
    expect(await userInput.textContent()).toContain('Answered')
    await userInput.getByRole('button').first().click()
    expect(await userInput.textContent()).toContain('hello')
    // The badge stays when the card is open.
    expect(await userInput.textContent()).toContain('Answered')
  })

  it('sends feedback on a plan instead of approving it', async () => {
    await type('Add a greeting file again')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    await card('plan').waitFor({ timeout: 15_000 })
    await card('plan').getByLabel('Feedback on the plan').fill('Call it greeting.txt instead.')
    await card('plan')
      .getByRole('button', { name: /^Send feedback/ })
      .click()
    await expect.poll(() => card('plan').count()).toBe(0)
    await expect.poll(turnsEnded, { timeout: 20_000 }).toBe(3)
    const latest = planCards().last()
    expect(await latest.textContent()).toContain('Changes requested')
    expect(await latest.getByTestId('plan-feedback').textContent()).toContain(
      'Call it greeting.txt instead.',
    )
    // Feedback isn't an approval: plan mode stays on.
    expect(await composer().getAttribute('data-plan-mode')).toBe('true')
  })
})
