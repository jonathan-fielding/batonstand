import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BRIDGE, BRIDGE_PATH, createExtensionPages, pageFile } from './extension-pages.ts'

let dir: string
let plugins: string
let ui: string

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'baton-pages-')))
  plugins = join(dir, 'plugins')
  ui = join(plugins, 'hello/1.0.0/ui')
  mkdirSync(join(ui, 'assets'), { recursive: true })
  writeFileSync(join(ui, 'index.html'), '<h1>Hello</h1>')
  writeFileSync(join(ui, 'assets/app.js'), 'export {}')
  writeFileSync(join(plugins, 'hello/1.0.0/host.js'), 'secret')
  writeFileSync(join(dir, 'outside.txt'), 'secret')
  symlinkSync(join(dir, 'outside.txt'), join(ui, 'link.txt'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('an extension’s files', () => {
  it('are those of its ui folder', async () => {
    expect(await pageFile(ui, '/')).toBe(join(ui, 'index.html'))
    expect(await pageFile(ui, '/assets/app.js')).toBe(join(ui, 'assets/app.js'))
  })

  it.each([
    '/../host.js',
    '/%2e%2e/host.js',
    '/..%2F..%2F..%2F..%2Foutside.txt',
    '/link.txt',
    '/assets',
    '/nothing',
    '/%E0%A4%A',
    '/a%00b',
  ])('and nothing else: %s', async (path) => {
    expect(await pageFile(ui, path)).toBeUndefined()
  })
})

describe('serving pages', () => {
  const id = 'a'.repeat(32)
  const pages = createExtensionPages('', 'app://batonstand')

  async function served(of: ReturnType<typeof createExtensionPages>) {
    let handler: ((request: Request) => Promise<Response>) | undefined
    of.handle({
      protocol: {
        handle: (_scheme: string, given: typeof handler) => {
          handler = given
        },
      },
    } as unknown as Session)
    return (path: string, host = id) =>
      (handler as NonNullable<typeof handler>)(new Request(`baton-ext://${host}${path}`))
  }

  it('answers with the file, sandboxed and with no way out', async () => {
    const own = createExtensionPages(plugins, 'app://batonstand')
    await own.serve([{ id, root: ui }])
    const get = await served(own)
    const page = await get('/index.html?page=hi')
    expect(await page.text()).toBe('<h1>Hello</h1>')
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const policy = page.headers.get('content-security-policy') ?? ''
    expect(policy).toContain('sandbox allow-scripts;')
    expect(policy).toContain("default-src 'none'")
    expect(policy).toContain(`script-src baton-ext://${id};`)
    expect(policy).toContain('frame-ancestors app:')
    expect(await (await get(BRIDGE_PATH)).text()).toBe(BRIDGE)
    expect((await get('/index.html', 'b'.repeat(32))).status).toBe(404)
  })

  it('serves no folder outside the installed plugins', async () => {
    const own = createExtensionPages(plugins, 'app://batonstand')
    await own.serve([{ id, root: dir }])
    expect((await (await served(own))('/outside.txt')).status).toBe(404)
    expect((await (await served(pages))('/index.html')).status).toBe(404)
  })
})
