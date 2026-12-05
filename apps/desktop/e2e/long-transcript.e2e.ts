import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * A chat of 2,000 messages in the packaged debug build: how long it takes to open, and whether
 * it scrolls smoothly. The figures are printed, for comparing runs.
 */
const MESSAGES = 2000
const SESSION = '11111111-1111-4111-8111-000000000009'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** One long turn: prose, code and tool calls with their results, in turn. */
function recording() {
  const messages: unknown[] = [
    { type: 'system', subtype: 'init', session_id: SESSION, uuid: id(0), cwd: '/workspace' },
  ]
  const say = (type: string, content: unknown[]) =>
    messages.push({
      type,
      message: { role: type, content },
      parent_tool_use_id: null,
      session_id: SESSION,
      uuid: id(messages.length),
    })
  for (let n = 0; messages.length < MESSAGES; n++) {
    say('assistant', [
      {
        type: 'text',
        text: `## Step ${n}\n\nLooking at **module ${n}**, which has:\n\n- a \`parse\` function\n- its tests\n\n\`\`\`ts\nexport const step${n} = (value: number) => value + ${n}\n\`\`\``,
      },
    ])
    say('assistant', [
      { type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: `echo ${n}` } },
    ])
    say('user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: `${n}` }])
  }
  say('assistant', [{ type: 'text', text: 'All done: this is the last message.' }])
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
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-long-')))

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
  const file = join(fixtures, 'long.json')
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
  await page.getByText('All done: this is the last message.').waitFor({ timeout: 150_000 })
}, 180_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const transcript = () => page.getByTestId('transcript')

describe('a 2,000-message transcript', () => {
  it('opens quickly, at its newest message', async () => {
    await page.reload()
    await page.waitForSelector('li[data-workspace]')
    const start = Date.now()
    await page.locator('li[data-workspace] button[data-row]').click()
    await page.getByText('All done: this is the last message.').waitFor({ timeout: 120_000 })
    const took = Date.now() - start
    console.log(`opened in ${took} ms`)
    expect(Number(await transcript().getAttribute('data-event-count'))).toBeGreaterThan(MESSAGES)
    await expect
      .poll(() => transcript().evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(8)
    // Roomy, for a slow virtual Mac: drawing after every event took over twice this on a fast one.
    expect(took).toBeLessThan(6_000)
  }, 150_000)

  it('scrolls smoothly from the end to the start, all of it expanded', async () => {
    // Its one turn is folded away until asked for.
    await page.keyboard.press('Control+o')
    await expect
      .poll(() => transcript().evaluate((el) => el.scrollHeight / el.clientHeight))
      .toBeGreaterThan(50)
    await transcript().evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const frames = await transcript().evaluate(async (el) => {
      const times: number[] = []
      let last = performance.now()
      // A screenful at a time, as a fast flick does.
      for (let n = 0; n < 120 && el.scrollTop > 0; n++) {
        el.scrollTop -= el.clientHeight
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
        const now = performance.now()
        times.push(now - last)
        last = now
      }
      return times
    })
    const sorted = [...frames].sort((a, b) => a - b)
    const at = (part: number) => Math.round(sorted[Math.floor((sorted.length - 1) * part)] ?? 0)
    console.log(`${frames.length} frames: median ${at(0.5)} ms, p95 ${at(0.95)}, worst ${at(1)}`)
    expect(frames.length).toBeGreaterThan(50)
    expect(at(0.95)).toBeLessThan(100)
  })

  it('stays responsive to typing', async () => {
    await page.getByRole('textbox', { name: 'Message' }).click()
    const start = Date.now()
    await page.keyboard.type('a message of forty characters, or about')
    const took = Date.now() - start
    console.log(`typed in ${took} ms`)
    expect(took).toBeLessThan(3_000)
  })

  it('has logged no errors', () => {
    expect(app.errors()).toEqual([])
  })
})
