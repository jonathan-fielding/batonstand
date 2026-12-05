import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * A long turn in the packaged debug build: it folds when it ends, a sub-agent's work is in its
 * card, and find in chat opens whatever hides a match.
 */
const SESSION = '11111111-1111-4111-8111-000000000010'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function recording() {
  const messages: unknown[] = [
    { type: 'system', subtype: 'init', session_id: SESSION, uuid: id(0), cwd: '/workspace' },
  ]
  const say = (type: string, content: unknown[], parent: string | null = null, extra = {}) =>
    messages.push({
      type,
      message: { role: type, content },
      parent_tool_use_id: parent,
      session_id: SESSION,
      uuid: id(messages.length),
      ...extra,
    })
  const call = (tool: string, name: string, input: object, out: string, parent?: string) => {
    say('assistant', [{ type: 'tool_use', id: tool, name, input }], parent)
    say('user', [{ type: 'tool_result', tool_use_id: tool, content: out }], parent)
  }
  // Enough turns' worth of work to fold, with a word far down in it.
  for (let n = 0; n < 6; n++) call(`toolu_${n}`, 'Bash', { command: `echo step ${n}` }, `step ${n}`)
  say('assistant', [
    {
      type: 'tool_use',
      id: 'toolu_agent',
      name: 'Agent',
      input: { description: 'Look about', prompt: 'Look about the folder.' },
    },
  ])
  say('assistant', [{ type: 'text', text: 'Looking about now.' }], 'toolu_agent')
  call('toolu_inner', 'Bash', { command: 'cat treasure' }, 'a pangolin', 'toolu_agent')
  say('user', [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'Found it.' }], null, {
    tool_use_result: {
      status: 'completed',
      content: [{ type: 'text', text: 'There is a **pangolin** in it.' }],
      totalToolUseCount: 1,
    },
  })
  for (let n = 6; n < 9; n++) call(`toolu_${n}`, 'Bash', { command: `echo step ${n}` }, `step ${n}`)
  say('assistant', [{ type: 'text', text: 'All done: one pangolin.' }])
  messages.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1000,
    session_id: SESSION,
    uuid: id(messages.length),
  })
  return { turns: [{ turnId: 't1', prompt: 'go', messages }] }
}

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-find-')))
const output = join(import.meta.dirname, 'output')

beforeAll(async () => {
  const repo = join(fixtures, 'web')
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
  git('commit', '--quiet', '--allow-empty', '-m', 'Initial commit')
  const file = join(fixtures, 'find.json')
  writeFileSync(file, JSON.stringify(recording()))
  app = await launchApp({
    env: { BATON_TEST_AGENT_RECORDING: file, BATON_TEST_AGENT_DELAY_MS: '0' },
  })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="web"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in web' }).click()
  await page.locator('li[data-workspace][data-state="ready"]').waitFor()
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type('go')
  await page.keyboard.press('Enter')
  await transcript().getByTestId('turn-meta').waitFor({ timeout: 30_000 })
  await page.locator('[data-testid="transcript"][data-status="idle"]').waitFor({ timeout: 20_000 })
}, 120_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')
const find = () => page.getByRole('searchbox', { name: 'Find in chat' })
const count = () => page.locator('search[aria-label="Find in chat"] [role="status"]').textContent()
/** The text of the match find is on, and whether it can be seen. */
const current = () =>
  page.evaluate(() => {
    const [range] = [...(CSS.highlights.get('baton-find-current') ?? [])] as Range[]
    if (!range) return undefined
    const box = range.getBoundingClientRect()
    const frame = document.querySelector('[data-testid="transcript"]')?.getBoundingClientRect()
    return {
      text: range.toString(),
      seen: !!frame && box.height > 0 && box.top >= frame.top && box.bottom <= frame.bottom,
    }
  })

async function screenshot(name: string) {
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, `${name}.png`), await page.screenshot())
}

describe('a long turn', () => {
  it('folds when it ends, keeping the question and the answer', async () => {
    const summary = transcript().getByTestId('turn-summary')
    expect(await summary.textContent()).toContain('9 tool calls, 1 subagent')
    expect(await transcript().getByTestId('tool-card').count()).toBe(0)
    expect(await transcript().getByTestId('assistant-message').textContent()).toBe(
      'All done: one pangolin.',
    )
    await screenshot('chat-folded')
  })

  it('finds what is folded away, opening what hides it', async () => {
    await app.clickMenuItem('find-in-chat')
    await expect.poll(() => find().evaluate((el) => el === document.activeElement)).toBe(true)
    await find().fill('PANGOLIN')
    // The sub-agent's command output, its report, and the answer: newest first.
    await expect.poll(count).toBe('3 of 3')
    await expect.poll(current).toEqual({ text: 'pangolin', seen: true })
    await find().press('Enter')
    await expect.poll(count).toBe('2 of 3')
    await expect.poll(() => transcript().getByTestId('agent-report').count()).toBe(1)
    await expect.poll(current).toEqual({ text: 'pangolin', seen: true })
    await find().press('Enter')
    await expect.poll(count).toBe('1 of 3')
    await expect
      .poll(() => transcript().getByTestId('agent-body').textContent())
      .toContain('> a pangolin')
    await expect.poll(current).toEqual({ text: 'pangolin', seen: true })
    await screenshot('chat-find')
    await find().press('Shift+Enter')
    await expect.poll(count).toBe('2 of 3')
  })

  it('says when there’s nothing, and closes with Escape', async () => {
    await find().fill('armadillo')
    await expect.poll(count).toBe('No matches')
    await find().press('Escape')
    await expect.poll(() => find().count()).toBe(0)
    expect(await page.evaluate(() => CSS.highlights.size)).toBe(0)
  })

  it('stays expanded with ⌃O, after a reload too', async () => {
    await page.reload()
    await page.waitForSelector('li[data-workspace]')
    await page.locator('li[data-workspace] button[data-row]').click()
    await transcript().getByTestId('turn-summary').waitFor()
    expect(await transcript().getByTestId('tool-card').count()).toBe(0)
    await page.keyboard.press('Control+o')
    await expect.poll(() => transcript().getByTestId('tool-card').count()).toBe(10)
    await screenshot('chat-expanded')
    await page.reload()
    await page.waitForSelector('li[data-workspace]')
    await page.locator('li[data-workspace] button[data-row]').click()
    await expect.poll(() => transcript().getByTestId('tool-card').count()).toBe(10)
  })

  it('has logged no errors', () => {
    expect(app.errors()).toEqual([])
  })
})
