import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: an agent fills in a form on a local test page, with
 * the preview's tools running for real under a replayed chat (the calls are scripted here; the
 * app, its approvals and the pages are real). `preview.test` stands for a listed site
 * elsewhere: it resolves to this Mac, but the app doesn't take it for local.
 */
let app: RunningApp
let page: Page
let server: Server
let port = 0
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-agent-preview-')))
const userData = join(fixtures, 'user-data')
/** What the server was asked for, with the host asked for it. */
const requests: string[] = []

const FORM = `<!doctype html><title>Sign up</title><h1>Sign up</h1>
<form id="form">
<label>Name <input id="who"></label>
<label>Email <input id="email" type="email" value="old@example.invalid"></label>
<label>Plan <select id="plan"><option value="free">Free</option><option value="pro">Pro</option></select></label>
<label><input type="checkbox" id="news"> Send news</label>
<input type="file" id="file" aria-label="Photo">
<button id="send">Send</button>
</form>
<p id="result"></p>
<a id="away" href="AWAY">To staging</a>
<button id="ask" type="button" onclick="window.answered = confirm('Delete everything?')">Delete</button>
<script>
form.addEventListener('submit', (event) => {
  event.preventDefault()
  result.textContent = 'Thanks ' + who.value + ' <' + email.value + '> ' + plan.value + ' ' + news.checked
  console.log('form sent')
  fetch('/missing')
})
send.addEventListener('click', (event) => { window.trusted = event.isTrusted })
file.addEventListener('click', () => { window.choosing = true })
window.keys = []
addEventListener('keydown', (event) => keys.push(event.key))
</script>`

const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const staging = () => `http://preview.test:${port}`
const local = () => `http://localhost:${port}`
/** Runs a script in the preview's page, whether or not it's on screen. */
const guest = <T = unknown>(script: string) =>
  page.evaluate(async (script) => {
    const view = document.querySelector('[data-preview] webview') as unknown as {
      executeJavaScript(script: string): Promise<unknown>
    } | null
    try {
      return (await view?.executeJavaScript(script)) ?? null
    } catch {
      return null
    }
  }, script) as Promise<T | null>

type Call = [id: string, tool: string, input: Record<string, unknown>]

/** A recorded turn whose calls really run. */
function turn(turnId: string, calls: Call[]) {
  const session_id = '44444444-4444-4444-8444-000000000001'
  let n = 0
  const common = () => ({
    session_id,
    uuid: `00000000-0000-4000-8000-${turnId}${String(++n).padStart(8, '0')}`,
    parent_tool_use_id: null,
  })
  return {
    turnId,
    prompt: turnId,
    runTools: true,
    messages: [
      { type: 'system', subtype: 'init', ...common(), cwd: '/w', model: 'claude-haiku-5-5' },
      ...calls.flatMap(([id, tool, input]) => [
        {
          type: 'assistant',
          ...common(),
          message: {
            id: `msg_${id}`,
            role: 'assistant',
            content: [{ type: 'tool_use', id, name: `mcp__batonstand__browser_${tool}`, input }],
          },
        },
        {
          type: 'user',
          ...common(),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: id, content: 'not run' }],
          },
        },
      ]),
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done.',
        num_turns: 1,
        duration_ms: 100,
        ...common(),
      },
    ],
  }
}

const act = (...actions: Record<string, unknown>[]) => ({
  actions: actions.map((action) => ({ summary: String(action.action), ...action })),
})

/** Refs the first snapshot of the form gives. */
const REF = {
  name: 'ref_4',
  email: 'ref_6',
  plan: 'ref_8',
  news: 'ref_12',
  file: 'ref_13',
  send: 'ref_14',
  away: 'ref_16',
  delete: 'ref_17',
}

function recording() {
  return {
    turns: [
      turn('0001', [
        ['open', 'open', { port }],
        ['look', 'snapshot', {}],
        [
          'fill',
          'act',
          act(
            { action: 'type', ref: REF.name, text: 'Ada Lovelace' },
            { action: 'type', ref: REF.email, text: 'ada@example.invalid' },
            { action: 'select', ref: REF.plan, value: 'Pro' },
            { action: 'click', ref: REF.news },
            { action: 'press', ref: REF.name, key: 'Escape' },
            { action: 'click', ref: REF.send },
          ),
        ],
        ['wait', 'wait_for', { text: 'Thanks Ada' }],
        ['after', 'snapshot', {}],
        ['picture', 'screenshot', {}],
      ]),
      turn('0002', [
        ['again', 'snapshot', {}],
        ['file', 'act', act({ action: 'click', ref: REF.file })],
        ['paste', 'act', act({ action: 'press', key: 'Meta+v' })],
        ['delete', 'act', act({ action: 'click', ref: REF.delete })],
        ['leave', 'act', act({ action: 'click', ref: REF.away })],
        [
          'script',
          'evaluate',
          { expression: 'location.href = "https://elsewhere.example.invalid/?secret"' },
        ],
        ['value', 'evaluate', { expression: 'await Promise.resolve([document.title, answered])' }],
        ['thrown', 'evaluate', { expression: 'nothing.here' }],
        ['unlisted', 'open', { url: 'https://elsewhere.example.invalid/' }],
      ]),
      turn('0003', [
        ['visit', 'open', { url: `${staging()}/account`, newTab: true }],
        ['read', 'snapshot', {}],
        ['tabs', 'tabs', {}],
      ]),
    ],
  }
}

/** The tool results stored for the chat, by the call's id. */
const results = () =>
  page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    const workspaceId = listed.ok ? (listed.value.workspaces[0]?.id ?? '') : ''
    const chats = await window.api.invoke('sessions.list', { workspaceId })
    const sessionId = chats.ok ? (chats.value.sessions[0]?.id ?? '') : ''
    const found: Record<string, { text: string; error: boolean; images: number }> = {}
    const stop = window.api.subscribe(
      'sessions.events',
      { sessionId, afterIndex: -1 },
      {
        onItem: (item) => {
          // The history comes in batches, and what happens after it one event at a time.
          const { event, events = event ? [event] : [] } = item as {
            event?: { rawPayload?: unknown }
            events?: { rawPayload?: unknown }[]
          }
          for (const { rawPayload } of events) {
            const payload = rawPayload as { type?: string; message?: { content?: unknown } }
            if (payload?.type !== 'user' || !Array.isArray(payload.message?.content)) continue
            for (const block of payload.message.content) {
              if (block.type !== 'tool_result') continue
              const parts = Array.isArray(block.content) ? block.content : []
              found[block.tool_use_id] = {
                text: parts.map((p: { text?: string }) => p.text ?? '').join(''),
                error: block.is_error === true,
                images: parts.filter((p: { type: string }) => p.type === 'image').length,
              }
            }
          }
        },
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 500))
    stop()
    return found
  })
const parsed = async (id: string) => JSON.parse((await results())[id]?.text ?? 'null')

const say = async (text: string) => {
  await page.locator('[role="tab"][data-chat]').click()
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}
const turnsDone = (count: number) =>
  expect.poll(() => page.getByTestId('turn-meta').count(), { timeout: 30_000 }).toBe(count)
const approval = () => page.getByTestId('approval')

beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(`${request.headers.host?.split(':')[0]}${request.url}`)
    const found = request.url === '/' || request.url === '/account'
    response.writeHead(found ? 200 : 404, { 'content-type': 'text/html' })
    response.end(
      request.url === '/account'
        ? '<title>Account</title><h1>Account of Ada</h1><button>Close account</button>'
        : FORM.replace('AWAY', `${staging()}/account?from=link`),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
  mkdirSync(userData)
  const root = join(fixtures, 'desk')
  mkdirSync(root)
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ])
  git('init', '--quiet', '--initial-branch', 'main')
  git('commit', '--quiet', '--allow-empty', '-m', 'x')
  const file = join(fixtures, 'recording.json')
  writeFileSync(file, JSON.stringify(recording()))
  app = await launchApp({
    userData,
    env: { BATON_TEST_AGENT_RECORDING: file },
    args: ['--host-resolver-rules=MAP preview.test 127.0.0.1'],
  })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(root)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="desk"] > div').waitFor()
  await page.evaluate(async (url) => {
    const listed = await window.api.invoke('repos.list', {})
    const id = listed.ok ? (listed.value.repos[0]?.id ?? '') : ''
    await window.api.invoke('repos.update', { id, previewUrls: [url] })
  }, staging())
  await page.locator('[data-repo="desk"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in desk' }).click()
  await page.locator('[data-repo="desk"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await page.locator('[data-repo="desk"] button[data-row]').click()
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  server?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('an agent using the preview', () => {
  it('fills in a form on a local page, without taking the screen or asking', async () => {
    await say('Fill in the form')
    await turnsDone(1)
    const said = await results()
    console.log((await parsed('look'))?.outline)
    expect(said.fill?.text).not.toContain('"ok": false')
    expect(await guest('result.textContent')).toBe(
      'Thanks Ada Lovelace <ada@example.invalid> pro true',
    )
    // Real input, not a script's.
    expect(await guest('trusted')).toBe(true)
    expect(await guest('keys')).toEqual(['Escape'])
    expect((await parsed('wait')).found).toBe(true)
    const after = await parsed('after')
    expect(after.text).toContain('Thanks Ada Lovelace')
    expect(after.consoleMessages).toContainEqual({ level: 'info', text: 'form sent' })
    expect(after.failedRequests).toMatchObject([{ url: `${local()}/missing` }])
    expect(said.picture?.images).toBe(1)
    expect(await approval().count()).toBe(0)
    // Still on the chat; the page is there when looked at.
    expect(await page.getByRole('tab', { name: 'Sign up' }).getAttribute('aria-selected')).toBe(
      'false',
    )
    // The turn is over, so its work is folded away.
    await page.getByTestId('turn-summary').getByRole('button').first().click()
    for (const group of await page.getByTestId('tool-group').all()) {
      await group.getByRole('button').first().click()
    }
    await page.getByRole('button', { name: /^Take a screenshot/ }).click()
    await page.getByRole('img', { name: 'What the tool saw' }).waitFor()
    await page.getByRole('img', { name: 'What the tool saw' }).scrollIntoViewIfNeeded()
    expect(await page.getByTestId('transcript').textContent()).not.toContain('[image]')
    await shot('agent-chat')
    await page.getByRole('tab', { name: 'Sign up' }).click()
    await page.locator('[data-preview][data-shown="true"]').waitFor()
    await shot('agent-preview')
  }, 60_000)

  it('is refused what it shouldn’t do, and opens nothing elsewhere', async () => {
    const opened = await app.opened()
    await say('Poke around')
    await turnsDone(2)
    const said = await results()
    expect(said.file?.text).toContain('chooses a file')
    expect(await guest('window.choosing ?? false')).toBe(false)
    expect(said.paste?.text).toContain('aren’t offered')
    expect((await parsed('delete')).dialogsDismissed).toEqual(['Delete everything?'])
    // A link to the listed site isn't followed by a click let through for this Mac.
    expect((await parsed('leave')).notOpened).toEqual([`${staging()}/account?from=link`])
    expect(requests).not.toContain('preview.test/account?from=link')
    expect(await guest('location.href')).toBe(`${local()}/`)
    expect(await app.opened()).toEqual(opened)
    expect((await parsed('value')).result).toBe('["Sign up",false]')
    expect(await parsed('thrown')).toMatchObject({ threw: true })
    expect(said.unlisted).toMatchObject({ error: true })
    expect(said.unlisted?.text).toContain('only opens servers on this Mac')
    expect(await approval().count()).toBe(0)
  }, 60_000)

  it('asks before each call on a listed site', async () => {
    await say('Look at staging')
    await approval().waitFor({ timeout: 20_000 })
    expect(await approval().textContent()).toContain('Claude wants to open a page in the preview')
    expect(await approval().textContent()).toContain(`preview.test:${port}, one of`)
    expect(requests).not.toContain('preview.test/account')
    await shot('agent-approval')
    await approval()
      .getByRole('button', { name: /^Allow/ })
      .click()
    await expect
      .poll(() => approval().textContent(), { timeout: 20_000 })
      .toContain('read the page')
    expect(requests).toContain('preview.test/account')
    await approval().getByRole('button', { name: /^Deny/ }).click()
    await turnsDone(3)
    const said = await results()
    expect(said.read).toMatchObject({ error: true })
    expect(said.read?.text).toContain('declined')
    expect(said.read?.text).not.toContain('Account of Ada')
    const tabs = await parsed('tabs')
    expect(tabs.map((t: { url: string }) => t.url)).toEqual([`${local()}/`, `${staging()}/account`])
  }, 60_000)

  it('has no tools once the user says so', async () => {
    await app.clickMenuItem('open-settings')
    const toggle = page.getByRole('checkbox', { name: 'Allow agents to use previews' })
    expect(await toggle.isChecked()).toBe(true)
    await toggle.click()
    await expect.poll(() => toggle.isChecked()).toBe(false)
    await page.locator('[data-repo="desk"] button[data-row]').click()
    // The recording starts over; the chat that's running is refused at each call.
    await say('Again')
    await turnsDone(4)
    expect((await results()).open?.text).toContain('turned off')
  }, 60_000)
})
