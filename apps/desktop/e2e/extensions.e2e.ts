import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeRegistry, extensionPackage } from '@batonstand/backend/fake-npm'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with extensions from a stand-in npm registry: one
 * without the network permission can't make requests. Also what installing one shows, its page
 * in a sandbox, commands, settings, secrets, and what happens when it crashes or hangs.
 */
let app: RunningApp
let page: Page
let npm: Awaited<ReturnType<typeof createFakeRegistry>>
let server: Server
let origin: string
const hits: string[] = []
const userData = mkdtempSync(join(tmpdir(), 'baton-extensions-'))

const HOST = `
let ctx
export function activate(context) {
  ctx = context
  ctx.commands.register('hello', () => ctx.ui.toast('Hello, ' + ctx.settings.get('who')))
  ctx.commands.register('show', () => ctx.ui.openPage('main'))
  ctx.pages.register('main', async ({ op, url, value }) => {
    try {
      if (op === 'fetch') {
        const answer = await ctx.http.fetch(url)
        return { status: answer.status, text: await answer.text() }
      }
      if (op === 'who') {
        const seen = Object.keys(process.env).filter((name) => name.startsWith('BATON_'))
        return { pid: process.pid, seen }
      }
      if (op === 'secret') {
        await ctx.secrets.set('token', value)
        return { token: await ctx.secrets.get('token') }
      }
      if (op === 'sql') {
        const db = await ctx.storage.sqlite()
        return db.prepare('select 40 + 2 as total').get()
      }
      if (op === 'push') await ctx.pages.post('main', value)
      if (op === 'crash') setTimeout(() => process.exit(3), 50)
      if (op === 'hang') setTimeout(() => { for (;;) {} }, 50)
      return {}
    } catch (error) {
      return { error: error.message }
    }
  })
}
export function deactivate() {
  return ctx.storage.kv.set('left', true)
}
`

const PAGE = `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="app.css">
<script src="/__baton/bridge.js"></script>
<h1>Probe page</h1>
<button type="button" id="who">Ask who</button>
<p id="answer"></p>
<p id="pushed"></p>
<script>window.inline = true</script>
<script type="module" src="app.mjs"></script>
`
const PAGE_SCRIPT = `
document.getElementById('who').addEventListener('click', async () => {
  const { pid } = await window.batonstand.request({ op: 'who' })
  document.getElementById('answer').textContent = 'Process ' + pid
})
window.batonstand.onMessage((message) => {
  document.getElementById('pushed').textContent = message.text
})
`
const STYLE = 'body { background: var(--baton-bg); color: var(--baton-fg); font: 14px sans-serif }'

const probe = (name: string, title: string, permissions: Record<string, unknown> = {}) =>
  extensionPackage(name, '1.0.0', {
    main: HOST,
    pages: { 'index.html': PAGE, 'app.mjs': PAGE_SCRIPT, 'app.css': STYLE },
    permissions,
    contributes: {
      pages: [{ id: 'main', title, icon: 'kanban' }],
      sidebar: [{ page: 'main' }],
      commands: [
        { id: 'hello', title: `${title}: Say hello` },
        { id: 'show', title: `${title}: Show` },
      ],
      settings: { who: { type: 'string', title: `${title} greets`, default: 'you' } },
    },
  })

const id = (name: string) => createHash('sha256').update(name).digest('hex').slice(0, 32)

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(request.url ?? '')
    response.end('from the server')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  npm = await createFakeRegistry()
  npm.publish(probe('offline', 'Offline'))
  npm.publish(probe('online', 'Online', { network: [origin], secrets: true }))
  app = await launchApp({ userData })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.clickMenuItem('open-settings')
  await openSettingsPage('Plugin options')
  const address = settings().getByRole('textbox', { name: 'Registry address' })
  await address.fill(npm.url)
  await settings().getByRole('button', { name: 'Save' }).click()
  await settings().locator('button:disabled', { hasText: 'Save' }).waitFor()
}, 40_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  await npm?.close()
  server?.close()
  rmSync(userData, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined

const settings = () =>
  page.getByRole('region', { name: /^(Find plugins|Installed plugins|Plugin options)$/ })
const dialog = () => page.getByRole('dialog')
const installed = (name: string) =>
  page.getByRole('region', { name: 'Installed' }).locator(`[data-plugin="${name}"]`)
const openSettingsPage = (name: string) =>
  page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name, exact: true })
    .click()
const sidebar = (title: string) => page.getByRole('button', { name: title, exact: true })
const frame = () => page.frameLocator('[data-testid="extension-frame"]')
const toast = (text: string) => page.getByTestId('toast').filter({ hasText: text })

interface Answer {
  pid?: number
  seen?: string[]
  status?: number
  text?: string
  token?: string
  total?: number
  error?: string
}
/** Asks the extension on screen, as its page would. */
const ask = (message: Record<string, unknown>) =>
  frame()
    .locator('body')
    .evaluate(
      (_body, wanted) =>
        (
          window as unknown as { batonstand: { request(m: unknown): Promise<unknown> } }
        ).batonstand.request(wanted),
      message,
    ) as Promise<Answer>

async function installByName(name: string) {
  await app.clickMenuItem('find-plugins')
  const field = settings().getByRole('textbox', { name: 'Package name' })
  await field.fill(name)
  await field.press('Enter')
  await dialog().waitFor()
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const state = (name: string) =>
  JSON.parse(readFileSync(join(userData, 'extension-data', id(name), 'state.json'), 'utf8'))
const secretNames = () => {
  const file = join(userData, 'secrets.json')
  return existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, 'utf8')).entries) : []
}

describe('extensions, end to end in the packaged app', () => {
  it('says what an extension is and asks for before installing it', async () => {
    await installByName('offline')
    expect(await dialog().getByRole('note').first().textContent()).toBeDefined()
    expect(await dialog().textContent()).toContain('An extension is code')
    expect(await dialog().getByRole('list', { name: 'Permissions' }).textContent()).toBe(
      'Nothing through Batonstand',
    )
    expect(await dialog().getByRole('list', { name: 'Adds' }).textContent()).toContain(
      'Page: Offline',
    )
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Cancel')
    await shot('extension-install')
    await dialog().getByRole('button', { name: 'Install' }).click()
    await app.clickMenuItem('update-plugins')
    await installed('offline').waitFor()
    await sidebar('Offline').waitFor()

    await installByName('online')
    const asked = await dialog().getByRole('list', { name: 'Permissions' }).textContent()
    expect(asked).toContain(`Connect to ${origin}`)
    expect(asked).toContain('Keep secrets of its own')
    await shot('extension-install-permissions')
    await dialog().getByRole('button', { name: 'Install' }).click()
    await sidebar('Online').waitFor()
    await app.clickMenuItem('update-plugins')
    expect(await installed('online').textContent()).toContain(`Allowed: Connect to ${origin}`)
  })

  it('shows its page in a sandbox, in the app’s theme', async () => {
    await sidebar('Offline').click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor({ timeout: 15_000 })
    expect(await page.getByTestId('extension-frame').getAttribute('sandbox')).toBe('allow-scripts')
    const colour = () =>
      frame()
        .locator('body')
        .evaluate((body) => getComputedStyle(body).backgroundColor)
    const own = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    await expect.poll(colour).toBe(await own())
    const inside = await frame()
      .locator('body')
      .evaluate(() => ({
        origin: self.origin,
        api: 'api' in window,
        inline: 'inline' in window,
        parent: (() => {
          try {
            return String(window.parent.document.title)
          } catch {
            return 'refused'
          }
        })(),
      }))
    // An origin of its own, no way into the app, and no inline scripts.
    expect(inside).toEqual({ origin: 'null', api: false, inline: false, parent: 'refused' })
    await frame().getByRole('button', { name: 'Ask who' }).click()
    await expect.poll(() => frame().locator('#answer').textContent()).toMatch(/^Process \d+$/)
    await ask({ op: 'push', value: { text: 'Sent by the extension' } })
    await expect.poll(() => frame().locator('#pushed').textContent()).toBe('Sent by the extension')
    await shot('extension-page')
  })

  it('makes no request for an extension without the network permission', async () => {
    const answer = await ask({ op: 'fetch', url: `${origin}/offline` })
    expect(answer.error).toContain('no network permission')
    // Nor can the page itself.
    const direct = await frame()
      .locator('body')
      .evaluate(
        (_body, url) =>
          fetch(url, { mode: 'no-cors' }).then(
            () => 'sent',
            () => 'blocked',
          ),
        `${origin}/direct`,
      )
    expect(direct).toBe('blocked')
    expect(hits).toEqual([])
  })

  it('keeps a page within its own extension', async () => {
    const where = () =>
      frame()
        .locator('body')
        .evaluate(() => location.href)
    const go = async (to: string) => {
      await frame()
        .locator('body')
        .evaluate((_body, url) => {
          location.href = url
        }, to)
      await page.waitForTimeout(500)
    }
    const own = await where()
    await go(`baton-ext://${id('online')}/index.html`)
    expect(await where()).toBe(own)
    // Anywhere on the web is refused by the window's own policy, leaving a dead page.
    await go(`${origin}/leave`)
    expect(await where()).not.toContain(origin)
    expect(hits).toEqual([])
    // Opening the page again brings it back.
    await sidebar('Online').click()
    await sidebar('Offline').click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor()
  })

  it('makes the requests an extension was allowed, and keeps its secrets', async () => {
    const offline = (await ask({ op: 'who' })) as Required<Answer>
    await sidebar('Online').click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor({ timeout: 15_000 })
    expect(await ask({ op: 'fetch', url: `${origin}/online` })).toEqual({
      status: 200,
      text: 'from the server',
    })
    // The same server by another name isn't what was allowed.
    const other = origin.replace('127.0.0.1', 'localhost')
    expect((await ask({ op: 'fetch', url: other })).error).toContain('isn’t allowed')
    expect(hits).toEqual(['/online'])
    // A process each, with none of the app's variables.
    const online = (await ask({ op: 'who' })) as Required<Answer>
    expect(online.pid).not.toBe(offline.pid)
    expect([...offline.seen, ...online.seen]).toEqual([])
    expect(await ask({ op: 'sql' })).toEqual({ total: 42 })

    expect(await ask({ op: 'secret', value: 'hunter2' })).toEqual({ token: 'hunter2' })
    expect(secretNames()).toEqual([`ext.${id('online')}.token`])
    expect(readFileSync(join(userData, 'secrets.json'), 'utf8')).not.toContain('hunter2')
  })

  it('runs a command from the palette, with the setting the user gave', async () => {
    await app.clickMenuItem('open-settings')
    await openSettingsPage('Installed plugins')
    const open = installed('online').getByRole('button', { name: 'Options for online' })
    const field = dialog().getByRole('textbox', { name: 'Online greets' })
    // Cancel keeps nothing.
    await open.click()
    await field.fill('Bob')
    await dialog().getByRole('button', { name: 'Cancel' }).click()
    await open.click()
    expect(await field.inputValue()).toBe('')
    await field.fill('Ada')
    await shot('extension-options')
    await field.press('Enter')
    await expect.poll(() => dialog().count()).toBe(0)
    await expect.poll(() => state('online').settings).toEqual({ who: 'Ada' })

    const run = async (title: string) => {
      await app.clickMenuItem('command-palette')
      await page.locator('dialog [cmdk-input]').fill(title)
      await expect
        .poll(() => page.locator('dialog [cmdk-item][data-selected="true"]').textContent())
        .toContain(title)
      await page.keyboard.press('Enter')
    }
    await run('Online: Say hello')
    await toast('online: Hello, Ada').waitFor()
    await run('Online: Show')
    await page.getByRole('region', { name: 'Online' }).waitFor()
  })

  it('stops one that crashes, and starts it again when asked', async () => {
    const before = (await ask({ op: 'who' })) as Required<Answer>
    await ask({ op: 'crash' })
    await toast('online stopped working. It crashed.').waitFor()
    const failed = page.getByRole('region', { name: 'Online' }).getByRole('alert')
    await expect.poll(() => failed.textContent()).toContain('It crashed.')
    await shot('extension-crashed')
    await failed.getByRole('button', { name: 'Restart' }).click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor({ timeout: 15_000 })
    const after = (await ask({ op: 'who' })) as Required<Answer>
    expect(after.pid).not.toBe(before.pid)
  })

  it('stops one that hangs, and leaves the others and the app working', async () => {
    await sidebar('Offline').click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor()
    const { pid } = (await ask({ op: 'who' })) as Required<Answer>
    await ask({ op: 'hang' })
    await toast('offline stopped working. It stopped responding.').waitFor({ timeout: 40_000 })
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
    await sidebar('Online').click()
    await frame().getByRole('heading', { name: 'Probe page' }).waitFor()
    expect((await ask({ op: 'who' })).pid).toBeDefined()
  }, 70_000)

  it('removes an extension with everything it stored', async () => {
    const { pid } = (await ask({ op: 'who' })) as Required<Answer>
    await app.clickMenuItem('open-settings')
    await openSettingsPage('Installed plugins')
    await installed('online').getByRole('button', { name: 'Remove' }).click()
    expect(await dialog().textContent()).toContain('secrets are deleted')
    await dialog().getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => installed('online').count()).toBe(0)
    await expect.poll(() => sidebar('Online').count()).toBe(0)
    await expect.poll(() => existsSync(join(userData, 'extension-data', id('online')))).toBe(false)
    expect(secretNames()).toEqual([])
    await expect.poll(() => alive(pid)).toBe(false)
  })

  it('lets an extension finish when it’s turned off', async () => {
    await installed('offline').getByRole('button', { name: 'Restart' }).click()
    await expect.poll(() => installed('offline').getByRole('alert').count()).toBe(0)
    await installed('offline').getByRole('checkbox', { name: 'Use offline' }).click()
    await expect.poll(() => sidebar('Offline').count()).toBe(0)
    await expect.poll(() => state('offline').kv).toEqual({ left: 'true' })
  })

  it('lets extensions finish as the app quits, and starts the ones that start with it', async () => {
    npm.publish(
      extensionPackage('early', '1.0.0', {
        activationEvents: ['onStartup'],
        main: `
          let ctx
          export async function activate(context) {
            ctx = context
            console.log('early is here')
            await ctx.storage.kv.set('starts', ((await ctx.storage.kv.get('starts')) ?? 0) + 1)
          }
          export function deactivate() {
            return ctx.storage.kv.set('finished', true)
          }
        `,
      }),
    )
    await installByName('early')
    await dialog().getByRole('button', { name: 'Install' }).click()
    const stored = () => {
      try {
        return state('early').kv
      } catch {
        return {}
      }
    }
    await expect.poll(stored).toEqual({ starts: '1' })
    expect(app.errors()).toEqual([])
    await app.close()
    expect(stored()).toEqual({ starts: '1', finished: 'true' })
    expect(readFileSync(join(userData, 'logs/backend.log'), 'utf8')).toMatch(
      /extension early stdout.*early is here/i,
    )
    app = await launchApp({ userData })
    page = app.page
    await expect.poll(stored, { timeout: 15_000 }).toMatchObject({ starts: '2' })
  }, 60_000)
})
