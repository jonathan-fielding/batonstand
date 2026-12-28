import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a dev server started with Run opens in the preview,
 * which keeps to this Mac and the repository's listed sites, and gives pages nothing of the
 * app's. `preview.test` stands for a site elsewhere: it resolves to this Mac, so a test can
 * serve it, but the app doesn't take it for local.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-preview-')))
const userData = join(fixtures, 'user-data')
const zdotdir = join(fixtures, 'zsh')
const violations: string[] = []
let port = 0

/** The dev server of the repository's run script. */
const SERVER = `
import { createServer } from 'node:http'
const port = Number(process.env.BATONSTAND_PORT)
const page = (title, body) => '<!doctype html><title>' + title + '</title><h1>' + title + '</h1>' + body
createServer((request, response) => {
  const path = new URL(request.url, 'http://x').pathname
  if (path === '/leave') {
    response.writeHead(302, { location: 'https://redirected.example.invalid/in' }).end()
    return
  }
  response.writeHead(200, { 'content-type': 'text/html' })
  if (path === '/next') response.end(page('Second page', ''))
  else if (path === '/popup') response.end(page('Popped up', ''))
  else response.end(page('Dev home', [
    '<a id="next" href="/next">Next</a>',
    '<a id="away" href="https://unlisted.example.invalid/docs">Away</a>',
    '<a id="leave" href="/leave">Redirect</a>',
    '<a id="popup" href="/popup" target="_blank">New window</a>',
    '<a id="popaway" href="https://popup.example.invalid/" target="_blank">New window away</a>',
    '<a id="mail" href="mailto:someone@example.invalid">Mail</a>',
  ].join(' ')))
}).listen(port, () => console.log('listening on ' + port))
`

const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const preview = () => page.getByRole('region', { name: 'Preview' })
const address = () => preview().getByRole('textbox', { name: 'Address' })
const go = async (text: string) => {
  await address().fill(text)
  await address().press('Enter')
}
const tool = (name: string) => preview().getByRole('button', { name, exact: true })
const notice = () => preview().getByRole('status')
const tabs = () => page.getByRole('tablist', { name: 'Workspace' }).getByRole('tab')
const previewTabs = async () =>
  (await tabs().allTextContents()).filter(
    (t) => !['Chat', 'Setup log', 'Initialization log'].includes(t),
  )
/** Runs a script in the page on screen; null while there's none to run it in. */
const guest = <T = unknown>(script: string) =>
  page.evaluate(async (script) => {
    const shown = [...document.querySelectorAll<HTMLElement>('[data-preview]')].find(
      (element) => element.dataset.shown === 'true',
    )
    const view = shown?.querySelector('webview') as unknown as {
      executeJavaScript(script: string, userGesture: boolean): Promise<unknown>
    } | null
    try {
      return (await view?.executeJavaScript(script, true)) ?? null
    } catch {
      return null
    }
  }, script) as Promise<T | null>
const heading = () => guest<string>('document.querySelector("h1")?.textContent')
const href = () => guest<string>('location.href')
const click = (id: string) => guest(`document.getElementById('${id}').click()`)
const base = () => `http://localhost:${port}`
const repo = () =>
  page.evaluate(async () => {
    const listed = await window.api.invoke('repos.list', {})
    return listed.ok ? listed.value.repos[0] : undefined
  })

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(zdotdir)
  writeFileSync(join(zdotdir, '.zshrc'), 'PROMPT="ready> "\n')
  const root = join(fixtures, 'kiosk')
  mkdirSync(root)
  writeFileSync(join(root, 'server.mjs'), SERVER)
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
  git('add', '.')
  git('commit', '--quiet', '-m', 'x')
  app = await launchApp({
    userData,
    env: { ZDOTDIR: zdotdir, SHELL: '/bin/zsh' },
    args: ['--host-resolver-rules=MAP preview.test 127.0.0.1'],
  })
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(root)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="kiosk"] > div').waitFor()
  const added = await repo()
  await page.evaluate(
    async ({ id, runScript }) => {
      await window.api.invoke('repos.update', { id, runScript })
    },
    { id: added?.id ?? '', runScript: `"${process.execPath}" server.mjs` },
  )
  await page.locator('[data-repo="kiosk"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in kiosk' }).click()
  await page.locator('[data-repo="kiosk"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await page.locator('[data-repo="kiosk"] button[data-row]').click()
  port = await page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? (listed.value.workspaces[0]?.port ?? 0) : 0
  })
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('a local dev server in the preview', () => {
  it('opens from the port the run script listens on', async () => {
    await app.clickMenuItem('toggle-run')
    const chip = page.getByRole('button', { name: `localhost:${port}` })
    await chip.waitFor({ timeout: 20_000 })
    await chip.click()
    await expect.poll(heading, { timeout: 10_000 }).toBe('Dev home')
    await expect.poll(() => address().inputValue()).toBe(`${base()}/`)
    await expect.poll(previewTabs).toEqual(['Dev home'])
    // The page fills the space left for it.
    const space = await page.getByTestId('preview-frame').boundingBox()
    const over = await page.locator('[data-preview] webview').boundingBox()
    expect(over).toEqual(space)
    expect(await guest('innerHeight')).toBeGreaterThan((space?.height ?? 0) - 2)
    expect(violations).toEqual([])
    await shot('preview')
  })

  it('gives the page nothing of the app’s', async () => {
    expect(
      await guest(
        '[typeof require, typeof process, typeof window.api, localStorage.getItem("preview-tabs")]',
      ),
    ).toEqual(['undefined', 'undefined', 'undefined', null])
    expect(
      await guest('fetch("app://batonstand/index.html").then(() => "read", () => "refused")'),
    ).toBe('refused')
  })

  it('goes forward and back, and to typed addresses', async () => {
    expect(await tool('Back').isDisabled()).toBe(true)
    await click('next')
    await expect.poll(heading).toBe('Second page')
    await expect.poll(() => address().inputValue()).toBe(`${base()}/next`)
    await tool('Back').click()
    await expect.poll(heading).toBe('Dev home')
    await tool('Forward').click()
    await expect.poll(heading).toBe('Second page')
    await go(`${port}`)
    await expect.poll(heading).toBe('Dev home')
    await go('two words')
    await preview().getByRole('alert').filter({ hasText: 'isn’t a web address' }).waitFor()
    await address().press('Escape')
  })

  it('stays loaded while something else is on screen', async () => {
    await guest('window.kept = "still here"')
    await page.locator('[role="tab"][data-chat]').click()
    await expect.poll(() => page.locator('[data-preview][data-shown="true"]').count()).toBe(0)
    await app.clickMenuItem('open-settings')
    await page.getByRole('heading', { level: 1 }).waitFor()
    await page.locator('[data-repo="kiosk"] button[data-row]').click()
    await tabs().filter({ hasText: 'Dev home' }).click()
    await expect.poll(() => guest('window.kept')).toBe('still here')
  })

  /** Whether the page covers exactly the space left for it. */
  const fits = async () => {
    const space = await page.getByTestId('preview-frame').boundingBox()
    const over = await page.locator('[data-preview] webview').boundingBox()
    return JSON.stringify(space) === JSON.stringify(over)
  }
  const width = async () => (await page.getByTestId('preview-frame').boundingBox())?.width ?? 0

  it('follows the panels as they move, and as their edges are dragged across it', async () => {
    const before = await width()
    await app.clickMenuItem('toggle-sidebar')
    await expect.poll(width).toBeGreaterThan(before)
    await expect.poll(fits).toBe(true)
    await app.clickMenuItem('toggle-sidebar')
    await expect.poll(width).toBe(before)
    await expect.poll(fits).toBe(true)

    // The edge between the page and the right panel, dragged leftwards over the page.
    const space = await page.getByTestId('preview-frame').boundingBox()
    const edges = await page.getByRole('separator').all()
    const boxes = await Promise.all(edges.map((edge) => edge.boundingBox()))
    const right = boxes.find(
      (box) => box && box.width < box.height && box.x > (space?.x ?? 0) + (space?.width ?? 0),
    )
    if (!right) throw new Error('No edge right of the page')
    const y = (space?.y ?? 0) + (space?.height ?? 0) / 2
    // Grabbed just beside the line, where the edge still takes hold.
    await page.mouse.move(right.x + right.width + 3, y)
    await page.mouse.down()
    await page.mouse.move(right.x - 150, y, { steps: 10 })
    await page.mouse.up()
    await expect.poll(width).toBeLessThan(before - 100)
    await expect.poll(fits).toBe(true)
    // The page takes the pointer again.
    await expect
      .poll(() =>
        page
          .locator('[data-preview][data-shown="true"] webview')
          .evaluate((element) => getComputedStyle(element).pointerEvents),
      )
      .toBe('auto')
  })

  it('stays under the command palette', async () => {
    await app.clickMenuItem('command-palette')
    await page.getByTestId('command-palette-dialog').waitFor()
    await shot('preview-palette')
    await page.keyboard.press('Escape')
  })
})

describe('addresses elsewhere', () => {
  const external = async (script: () => Promise<unknown>, url: string) => {
    await script()
    await expect.poll(() => app.opened()).toContain(url)
    await notice()
      .filter({ hasText: `${new URL(url).host} opened in your browser.` })
      .waitFor()
    await tool('Dismiss').click()
    expect(await heading()).toBe('Dev home')
    expect(await href()).toBe(`${base()}/`)
  }

  it('go to the browser from a link, a script or a redirect', async () => {
    await external(() => click('away'), 'https://unlisted.example.invalid/docs')
    await external(
      () => guest('location.href = "https://script.example.invalid/x"'),
      'https://script.example.invalid/x',
    )
    await external(() => click('leave'), 'https://redirected.example.invalid/in')
  })

  it('go to the browser from the address bar, and from a new window', async () => {
    await external(() => go('typed.example.invalid'), 'https://typed.example.invalid/')
    await external(() => click('popaway'), 'https://popup.example.invalid/')
    expect(await previewTabs()).toEqual(['Dev home'])
  })

  it('aren’t loaded however the page is told to', async () => {
    await page.evaluate(() => {
      const view = document.querySelector('[data-preview] webview') as unknown as {
        loadURL(url: string): Promise<void>
      }
      return view.loadURL('https://forced.example.invalid/').catch(() => {})
    })
    await expect.poll(() => app.opened()).toContain('https://forced.example.invalid/')
    expect(await href()).not.toContain('forced')
    await go(`${port}`)
    await expect.poll(heading).toBe('Dev home')
  })

  it('start no other app', async () => {
    const before = await app.opened()
    await click('mail')
    await page.waitForTimeout(1000)
    expect(await app.opened()).toEqual(before)
    expect(await heading()).toBe('Dev home')
    expect(await notice().getByRole('button', { name: 'Always open it here' }).count()).toBe(0)
    if (await notice().count()) await tool('Dismiss').click()
  })

  it('open here once listed', async () => {
    const elsewhere = `http://preview.test:${port}`
    // Plain http elsewhere isn't even handed to the browser.
    await go(`${elsewhere}/next`)
    await notice().filter({ hasText: 'can’t be opened from here' }).waitFor()
    expect(await app.opened()).not.toContain(`${elsewhere}/next`)
    expect(await heading()).toBe('Dev home')
    await notice().getByRole('button', { name: 'Always open it here' }).click()
    // All at once, so a failure says how far it got.
    await expect
      .poll(async () => ({
        listed: (await repo())?.previewUrls,
        notices: await notice().allTextContents(),
        alerts: await preview().getByRole('alert').allTextContents(),
        href: await href(),
        heading: await heading(),
      }))
      .toEqual({
        listed: [elsewhere],
        notices: [],
        alerts: [],
        href: `${elsewhere}/next`,
        heading: 'Second page',
      })
  })
})

describe('preview tabs', () => {
  it('open for a page’s new window', async () => {
    await go(`${port}`)
    await expect.poll(heading).toBe('Dev home')
    await click('popup')
    await expect.poll(heading).toBe('Popped up')
    await expect.poll(previewTabs).toEqual(['Dev home', 'Popped up'])
  })

  it('say when a page doesn’t load, and try again', async () => {
    await page.getByRole('button', { name: 'New preview tab' }).click()
    await expect.poll(previewTabs).toEqual(['Dev home', 'Popped up', 'New preview'])
    await preview()
      .getByRole('button', { name: `${base()}/` })
      .waitFor()
    await shot('preview-start')
    const closed = await freePort()
    await go(`${closed}`)
    await preview().getByRole('alert').filter({ hasText: 'ERR_CONNECTION_REFUSED' }).waitFor()
    expect(await page.locator('[data-preview][data-shown="true"]').count()).toBe(0)
    await preview().getByRole('button', { name: 'Try again' }).click()
    await preview().getByRole('alert').filter({ hasText: 'ERR_CONNECTION_REFUSED' }).waitFor()
    await go(`${port}/next`)
    await expect.poll(heading).toBe('Second page')
  })

  it('close with ⌘W, one at a time', async () => {
    await app.clickMenuItem('close-tab')
    await expect.poll(previewTabs).toEqual(['Dev home', 'Popped up'])
    await expect.poll(heading).toBe('Popped up')
    await page.getByRole('button', { name: 'Close preview Popped up' }).click()
    await expect.poll(heading).toBe('Dev home')
  })

  it('keep their cookies until cleared', async () => {
    await guest('document.cookie = "signed=in; max-age=600"')
    expect(await guest('document.cookie')).toBe('signed=in')
    await tool('Clear preview data').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Clear' }).click()
    await expect.poll(() => guest('document.cookie')).toBe('')
  })

  it('come back after a reload of the window, loading when shown', async () => {
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await page.locator('[data-repo="kiosk"] button[data-row]').click()
    await expect.poll(previewTabs).toEqual(['Dev home'])
    expect(await page.locator('webview').count()).toBe(0)
    await tabs().filter({ hasText: 'Dev home' }).click()
    await expect.poll(heading, { timeout: 10_000 }).toBe('Dev home')
  })
})

describe('the preview URLs setting', () => {
  it('is where Open preview goes first', async () => {
    await page.getByRole('button', { name: 'Close preview Dev home' }).click()
    await expect.poll(previewTabs).toEqual([])
    await page.locator('[data-repo="kiosk"] > div > button:not([aria-expanded])').first().click()
    const field = page.getByRole('textbox', { name: 'Preview URLs' })
    await field.fill('not an address')
    await page.getByRole('alert').filter({ hasText: 'isn’t a web address' }).waitFor()
    expect(await page.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true)
    await field.fill('http://localhost:$BATONSTAND_PORT/next\n')
    await page.getByRole('button', { name: 'Save' }).click()
    await page.getByText('Saved').waitFor()
    await page.locator('[data-repo="kiosk"] button[data-row]').click()
    await app.clickMenuItem('open-localhost')
    await expect.poll(heading, { timeout: 10_000 }).toBe('Second page')
    expect(await href()).toBe(`${base()}/next`)
  })
})

describe('webviews', () => {
  /** Whether a webview made by hand gets a page, and what that page can reach. */
  const attach = (attributes: Record<string, string>) =>
    page.evaluate(async (attributes) => {
      const view = document.createElement('webview') as HTMLElement & {
        executeJavaScript(script: string): Promise<unknown>
      }
      for (const [name, value] of Object.entries(attributes)) view.setAttribute(name, value)
      view.style.cssText = 'position:fixed;width:10px;height:10px'
      const ready = new Promise((resolve) => {
        view.addEventListener('dom-ready', () => resolve(true))
        setTimeout(() => resolve(false), 5000)
      })
      document.body.append(view)
      const attached = await ready
      const reaches = attached
        ? await view.executeJavaScript('[typeof require, typeof process]')
        : null
      view.remove()
      return { attached, reaches }
    }, attributes)

  it('are only the preview’s, and can’t ask for more', async () => {
    const workspaceId = await page.evaluate(async () => {
      const listed = await window.api.invoke('workspaces.list', {})
      return listed.ok ? (listed.value.workspaces[0]?.id ?? '') : ''
    })
    const partition = `persist:preview-${workspaceId}`
    const src = `${base()}/next`
    expect((await attach({ src })).attached).toBe(false)
    expect((await attach({ src, partition: 'persist:other' })).attached).toBe(false)
    expect((await attach({ src: 'https://unlisted.example.invalid/', partition })).attached).toBe(
      false,
    )
    expect((await attach({ src: 'file:///etc/hosts', partition })).attached).toBe(false)
    expect(
      await attach({
        src,
        partition,
        nodeintegration: 'true',
        nodeintegrationinsubframes: 'true',
        webpreferences: 'contextIsolation=no,sandbox=no,nodeIntegration=yes',
        preload: 'file:///tmp/none.js',
      }),
    ).toEqual({ attached: true, reaches: ['undefined', 'undefined'] })
  })
})
