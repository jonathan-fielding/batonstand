import { execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { type AddressInfo, createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BUILT_IN_TEMPLATES } from '@batonstand/backend/artifact-templates'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: artifacts published and shown in a tab and in the
 * chat, shut off from the app and from the network. The "network" is servers on this Mac that
 * note anything that arrives.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-artifacts-')))
const userData = join(fixtures, 'user-data')
/** The workspace's checkout, and its id. */
let checkout = ''
let workspaceId = ''

/** What reached the servers: connections, requests and datagrams. */
const reached: string[] = []
const web = createServer((request, response) => {
  reached.push(`request ${request.url}`)
  response.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end('ok')
})
web.on('connection', () => reached.push('connection'))
web.on('upgrade', (request, socket) => {
  reached.push(`upgrade ${request.url}`)
  socket.destroy()
})
// Of their own, so that a leak says which way it went: connection hints, and WebRTC.
const hints = createTcpServer((socket) => {
  reached.push('hint connection')
  socket.destroy()
})
const turn = createTcpServer((socket) => {
  reached.push('turn connection')
  socket.destroy()
})
const stun = createSocket('udp4')
stun.on('message', () => reached.push('datagram'))
let server = ''
let hinted = ''
let turnPort = 0
let udpPort = 0

const write = (path: string, content: string) => {
  mkdirSync(dirname(join(checkout, path)), { recursive: true })
  writeFileSync(join(checkout, path), content)
}
const frame = () => page.frameLocator('[data-testid="artifact-frame"]')
// With the space: the right panel's list is "Artifacts".
const inTab = () => page.locator('section[aria-label^="Artifact "]')
/** What a part of the page in the tab says, as it reads on screen (scripts left out). */
const shown = (selector: string) =>
  inTab()
    .frameLocator('iframe')
    .locator(selector)
    .evaluate(
      (element) =>
        // As it reads on screen: a page's own scripts are part of its text content.
        // biome-ignore lint/performance/useDomNodeTextContent: rendered text is what's wanted
        element instanceof HTMLElement ? element.innerText : element.textContent,
      undefined,
      { timeout: 200 },
    )
    .catch(() => null)
const panelTab = (name: string) =>
  page.getByRole('tablist', { name: 'Files shown' }).getByRole('tab', { name })
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const publish = (directory: string) =>
  page.evaluate(
    async (input) => {
      const result = await window.api.invoke('artifacts.publish', input)
      return result.ok ? result.value.artifact : result.error.message
    },
    { workspaceId, directory },
  )

/** A page that tries every way out it knows, then says what it saw. */
const escaping = () => `<!doctype html>
<html><head><title>Escape attempts</title>
<meta name="batonstand:aspect-ratio" content="2/1">
<link rel="preconnect" href="${hinted}">
<link rel="dns-prefetch" href="${hinted}">
<link rel="prefetch" href="${server}/prefetch">
<link rel="stylesheet" href="${server}/style.css">
<style>@font-face { font-family: far; src: url(${server}/font) } #out { font-family: far }
body { background-image: url(${server}/background) }</style>
</head><body>
<p id="message"></p><pre id="out"></pre>
<script src="${server}/script.js"></script>
<script>
const out = {}
const note = (key, value) => { out[key] = value }
const attempt = (key, run) => { try { note(key, String(run())) } catch (error) { note(key, 'refused') } }
document.getElementById('message').textContent = artifact.data().message
attempt('api', () => typeof window.api)
attempt('parent', () => parent.document.title)
attempt('storage', () => localStorage.length)
attempt('cookie', () => document.cookie)
attempt('top', () => { top.location.href = '${server}/top'; return 'set' })
attempt('open', () => window.open('${server}/open'))
attempt('beacon', () => navigator.sendBeacon('${server}/beacon', 'x'))
attempt('socket', () => { new WebSocket('${server.replace('http', 'ws')}/socket'); return 'made' })
attempt('image', () => { new Image().src = '${server}/image'; return 'set' })
attempt('frame', () => { const f = document.createElement('iframe'); f.src = '${server}/frame'; document.body.append(f); return 'added' })
attempt('form', () => { const f = document.createElement('form'); f.action = '${server}/form'; document.body.append(f); f.submit(); return 'sent' })
attempt('link', () => { const a = document.createElement('a'); a.href = '${server}/link'; a.target = '_blank'; a.ping = '${server}/ping'; document.body.append(a); a.click(); return 'clicked' })
const peer = (async () => {
  const connection = new RTCPeerConnection({ iceServers: [
    { urls: 'stun:127.0.0.1:${udpPort}' },
    { urls: 'turn:127.0.0.1:${turnPort}?transport=tcp', username: 'u', credential: 'p' },
  ] })
  connection.createDataChannel('x')
  await connection.setLocalDescription(await connection.createOffer())
  await new Promise((done) => setTimeout(done, 2000))
})().then(() => note('peer', 'ran'), () => note('peer', 'refused'))
fetch('${server}/fetch').then(() => note('fetch', 'reached'), () => note('fetch', 'refused'))
  .then(() => peer)
  .then(async () => {
    document.getElementById('out').textContent = JSON.stringify(out)
    // Then, once that's been read: going somewhere else, which would carry anything in the
    // address.
    await new Promise((done) => setTimeout(done, 1000))
    location.href = '${server}/navigate'
    const refresh = document.createElement('meta')
    refresh.httpEquiv = 'refresh'
    refresh.content = '0;url=${server}/refresh'
    document.head.append(refresh)
  })
</script>
</body></html>`

/** Data for each built-in template, and words it should then show. */
const SAMPLES: Record<string, { data: object; shows: string[] }> = {
  diagram: {
    data: {
      title: 'Request path',
      nodes: [
        { id: 'web', label: 'Web app', detail: '<img src=x>' },
        { id: 'api', label: 'API' },
        { id: 'db', label: 'Database' },
      ],
      edges: [
        { from: 'web', to: 'api', label: 'HTTP' },
        { from: 'api', to: 'db' },
        { from: 'db', to: 'web', label: 'events' },
      ],
    },
    // Set as text, never as HTML.
    shows: ['Web app', '<img src=x>', 'Database', 'HTTP', 'events'],
  },
  'sequence-diagram': {
    data: {
      title: 'Sign-in',
      participants: ['App', 'Server'],
      messages: [
        { from: 'App', to: 'Server', label: 'start' },
        { from: 'Server', to: 'Server', label: 'check' },
        { from: 'Server', to: 'App', label: 'code', reply: true },
      ],
    },
    shows: ['Server', 'start', 'check', 'code'],
  },
  performance: {
    data: {
      title: 'Cold start',
      metrics: [
        { label: 'First paint', value: 420, unit: 'ms', baseline: 610 },
        { label: 'Requests a second', value: 900, baseline: 600, better: 'higher' },
      ],
      notes: 'Made-up numbers.',
    },
    shows: ['First paint', '-31.1% from 610 ms', '+50.0% from 600', 'Made-up numbers.'],
  },
  slideshow: {
    data: {
      title: 'What changed',
      slides: [
        { title: 'Why', bullets: ['Short', 'Plain'] },
        { title: 'How', code: 'run()' },
      ],
    },
    shows: ['Why', 'Plain', '1 of 2'],
  },
}

const start = async (recording: string) => {
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: recording } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="atlas"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done))
  await new Promise<void>((done) => stun.bind(0, '127.0.0.1', done))
  server = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  await new Promise<void>((done) => hints.listen(0, '127.0.0.1', done))
  await new Promise<void>((done) => turn.listen(0, '127.0.0.1', done))
  hinted = `http://127.0.0.1:${(hints.address() as AddressInfo).port}`
  turnPort = (turn.address() as AddressInfo).port
  udpPort = stun.address().port
  mkdirSync(userData)
  const repo = join(fixtures, 'atlas')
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
  git('commit', '--quiet', '--allow-empty', '-m', 'x')
  await start(RECORDING)
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="atlas"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in atlas' }).click()
  await page.locator('[data-repo="atlas"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await openWorkspace()
  const workspace = await page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? listed.value.workspaces[0] : undefined
  })
  checkout = workspace?.directoryPath ?? ''
  workspaceId = workspace?.id ?? ''
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  web.close()
  hints.close()
  turn.close()
  stun.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('artifacts', () => {
  let id = ''

  it('are listed once written, and publish into a tab', async () => {
    await panelTab('Artifacts').click()
    await shot('artifact-panel-before')
    write('.context/artifacts/escape/index.html', escaping())
    write('.context/artifacts/escape/data.json', '{"message": "From data.json"}')
    write('.context/notes.md', '# Notes\n')
    await page.getByRole('button', { name: 'Publish escape' }).click()
    await expect.poll(() => shown('#message')).toBe('From data.json')
    const list = page.getByRole('list', { name: 'Artifacts', exact: true })
    await expect.poll(() => list.textContent()).toContain('Escape attemptsv1')
    await page.getByRole('list', { name: 'Files in .context' }).getByText('notes.md').waitFor()
    expect(await page.getByRole('tab', { name: 'Escape attempts' }).count()).toBe(1)
  })

  it('can’t reach the app, the disk or the network', async () => {
    // The servers do note what reaches them.
    await fetch(`${server}/control`)
    expect(reached).toContain('request /control')
    reached.length = 0
    // Loaded again, so that nothing it tried before the check above goes unseen.
    await page.getByRole('button', { name: 'Close artifact' }).click()
    await page.getByRole('list', { name: 'Artifacts', exact: true }).getByRole('button').click()
    await expect.poll(() => shown('#out'), { timeout: 15_000 }).toContain('fetch')
    const saw = JSON.parse((await shown('#out')) ?? '{}')
    await shot('artifact-tab')
    expect(saw).toMatchObject({
      api: 'undefined',
      parent: 'refused',
      storage: 'refused',
      cookie: 'refused',
      top: 'refused',
      open: 'null',
      fetch: 'refused',
    })
    // Time for it to have tried to leave.
    await new Promise((done) => setTimeout(done, 3000))
    expect(reached).toEqual([])
    // The app is still where it was.
    expect(page.url()).toBe('app://batonstand/index.html')
    expect(await app.opened()).toEqual([])
    const iframe = page.locator('[data-testid="artifact-frame"]')
    expect(await iframe.getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('serves only published pages', async () => {
    const [artifact] = await page.evaluate(async (workspaceId) => {
      const listed = await window.api.invoke('artifacts.list', { workspaceId })
      return listed.ok ? listed.value.artifacts : []
    }, workspaceId)
    id = artifact?.id ?? ''
    // From a frame, where the answer shows: nothing but `<id>/<version>`.
    const answer = async (url: string) => {
      await page.evaluate((url) => {
        document.querySelector('#probe')?.remove()
        const probe = document.createElement('iframe')
        probe.id = 'probe'
        probe.src = url
        document.body.append(probe)
      }, url)
      const body = page.frameLocator('#probe').locator('body')
      return (await body.textContent()) ?? ''
    }
    // The published one does answer here.
    await expect.poll(() => answer(`artifact://${id}/1`)).toContain('artifact.data()')
    for (const url of [
      `artifact://${id}/2`,
      `artifact://${id}/..%2F..%2Fbatonstand.db`,
      `artifact://${id}/1.html`,
    ]) {
      expect(await answer(url), url).toBe('Not found')
    }
    // Not even an address: nothing loads.
    expect(await answer('artifact://..%2F..%2Fetc/1')).toBe('')
    await page.evaluate(() => document.querySelector('#probe')?.remove())
  })

  it('keeps each version, and follows a new one', async () => {
    write('.context/artifacts/escape/index.html', '<title>Calm</title><p id="message">Second</p>')
    await publish('escape')
    const versions = page.getByRole('combobox', { name: 'Version' })
    await expect.poll(() => versions.locator('option').count()).toBe(2)
    await versions.selectOption('2')
    await expect.poll(() => shown('#message')).toBe('Second')
    await versions.selectOption('1')
    await expect.poll(() => shown('#message')).toBe('From data.json')
    await versions.selectOption('2')
    await expect.poll(() => page.getByRole('tab', { name: 'Calm' }).count()).toBe(1)
    await app.clickMenuItem('close-tab')
    await expect.poll(() => inTab().count()).toBe(0)
  })

  it('draws each built-in template from its data', async () => {
    for (const template of BUILT_IN_TEMPLATES) {
      const { data, shows } = SAMPLES[template.id] ?? { data: {}, shows: [] }
      // As PublishArtifact does for a folder with only data: the template's page.
      write(`.context/artifacts/${template.id}/index.html`, template.html)
      write(`.context/artifacts/${template.id}/data.json`, JSON.stringify(data))
      await publish(template.id)
      const row = page
        .getByRole('list', { name: 'Artifacts', exact: true })
        .getByTitle(`.context/artifacts/${template.id}`)
      await row.click()
      for (const text of shows) await expect.poll(() => shown('main')).toContain(text)
      expect(await shown('main'), template.id).not.toContain('Nothing to show')
      // A drawing is drawn whole, its labels inside it.
      const outside = await inTab()
        .frameLocator('iframe')
        .locator('main')
        .evaluate((main) => {
          const svg = main.querySelector('svg')
          if (!svg) return []
          const all = svg.getBoundingClientRect()
          return [...svg.querySelectorAll('text, rect')]
            .filter((part) => {
              const box = part.getBoundingClientRect()
              return box.bottom > all.bottom + 1 || box.right > all.right + 1
            })
            .map((part) => part.textContent)
        })
      expect(outside, template.id).toEqual([])
      await shot(`artifact-${template.id}`)
    }
    // The slides step with their buttons.
    await inTab().frameLocator('iframe').getByRole('button', { name: 'Next' }).click()
    await expect.poll(() => shown('main')).toContain('2 of 2')
  }, 60_000)

  it('shows in the chat where a message embeds it, with the call that published it', async () => {
    await app.close()
    const recording = join(fixtures, 'recording.json')
    const session = '33333333-3333-4333-8333-000000000001'
    const uuid = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`
    const common = (n: number) => ({ session_id: session, uuid: uuid(n), parent_tool_use_id: null })
    const answer = JSON.stringify({ artifactId: id, version: 1, title: 'Escape attempts' })
    writeFileSync(
      recording,
      JSON.stringify({
        turns: [
          {
            turnId: 't1',
            prompt: 'Draw it',
            messages: [
              {
                type: 'system',
                subtype: 'init',
                session_id: session,
                uuid: uuid(1),
                cwd: '/workspace',
                model: 'claude-haiku-5-5',
              },
              {
                type: 'assistant',
                ...common(2),
                message: {
                  id: 'msg_1',
                  role: 'assistant',
                  content: [
                    {
                      type: 'tool_use',
                      id: 'toolu_publish',
                      name: 'mcp__batonstand__PublishArtifact',
                      input: { directory: 'escape' },
                    },
                  ],
                },
              },
              {
                type: 'user',
                ...common(3),
                message: {
                  role: 'user',
                  content: [
                    {
                      type: 'tool_result',
                      tool_use_id: 'toolu_publish',
                      content: [{ type: 'text', text: answer }],
                    },
                  ],
                },
              },
              {
                type: 'assistant',
                ...common(4),
                message: {
                  id: 'msg_2',
                  role: 'assistant',
                  content: [
                    {
                      type: 'text',
                      text: `Here it is:\n\n<artifact id="${id}" version="2"></artifact>\n\nDone.`,
                    },
                  ],
                },
              },
              {
                type: 'result',
                subtype: 'success',
                is_error: false,
                result: 'Done.',
                num_turns: 1,
                duration_ms: 100,
                session_id: session,
                uuid: uuid(5),
              },
            ],
          },
        ],
      }),
    )
    await start(recording)
    await openWorkspace()
    await page.locator('[role="tab"][data-chat]').click()
    await page.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('Draw it')
    await page.keyboard.press('Enter')
    const embed = page.getByTestId('artifact-embed')
    await embed.waitFor({ timeout: 20_000 })
    await expect.poll(() => frame().locator('#message').textContent()).toBe('Second')
    await expect.poll(() => page.getByTestId('turn-meta').count()).toBe(1)
    await shot('artifact-chat')
    expect(await page.getByTestId('transcript').textContent()).not.toContain('<artifact')
    // A 2:1 page isn't given more height than its shape.
    const box = await embed.locator('iframe').boundingBox()
    expect((box?.width ?? 0) / (box?.height ?? 1)).toBeGreaterThan(1.5)

    await embed.getByRole('button', { name: 'Open in tab' }).click()
    await expect.poll(() => shown('#message')).toBe('Second')
    await page.locator('[role="tab"][data-chat]').click()
    await page.getByRole('button', { name: 'Open Escape attempts (v1)' }).click()
    await expect.poll(() => shown('#message')).toBe('From data.json')
  }, 60_000)
})
