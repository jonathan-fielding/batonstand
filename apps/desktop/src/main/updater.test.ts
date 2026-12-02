import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdatePreferences, UpdateStatus } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUpdater, DEFAULT_PREFERENCES, type UpdaterOptions } from './updater.ts'

/** A fake GitHub: the API's releases, and the files they link to. */
interface FakeGitHub {
  url: string
  /** What's published; change it to publish more. */
  releases: unknown[]
  files: Map<string, Buffer>
  /** Each request's path and headers. */
  requests: { path: string; headers: IncomingHttpHeaders }[]
  close(): Promise<void>
}

async function fakeGitHub(): Promise<FakeGitHub> {
  const fake: Omit<FakeGitHub, 'url' | 'close'> = { releases: [], files: new Map(), requests: [] }
  const server: Server = createServer((request, response) => {
    const path = request.url ?? ''
    fake.requests.push({ path, headers: request.headers })
    const json = (status: number, body: unknown) => {
      const text = JSON.stringify(body)
      const etag = `"${createHash('sha1').update(text).digest('hex')}"`
      if (request.headers['if-none-match'] === etag) return response.writeHead(304).end()
      response.writeHead(status, { 'Content-Type': 'application/json', ETag: etag }).end(text)
    }
    const published = fake.releases as { draft: boolean; prerelease: boolean }[]
    if (path === '/repos/o/r/releases/latest') {
      const latest = published.find((one) => !one.draft && !one.prerelease)
      return latest ? json(200, latest) : json(404, { message: 'Not Found' })
    }
    if (path.startsWith('/repos/o/r/releases?')) return json(200, published)
    const file = fake.files.get(path)
    if (file) return response.writeHead(200, { 'Content-Length': file.length }).end(file)
    response.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    ...fake,
    url,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

/** Publishes a version with its zip and manifest; `served` changes the zip GitHub hands out. */
function publish(
  github: FakeGitHub,
  version: string,
  { prerelease = false, served }: { prerelease?: boolean; served?: (zip: Buffer) => Buffer } = {},
) {
  const zip = Buffer.from(`the app, version ${version}`.repeat(1000))
  const name = `Batonstand-${version}-arm64.zip`
  const manifest = Buffer.from(
    JSON.stringify({ version, files: [{ name, size: zip.length, sha256: sha256(zip) }] }),
  )
  github.files.set(`/download/${name}`, served ? served(Buffer.from(zip)) : zip)
  github.files.set(`/download/${version}/latest-mac.json`, manifest)
  github.releases.unshift({
    tag_name: `v${version}`,
    html_url: `${github.url}/releases/tag/v${version}`,
    body: `## ${version}\n\nNew things.`,
    draft: false,
    prerelease,
    assets: [
      {
        name,
        size: zip.length,
        browser_download_url: `${github.url}/download/${name}`,
        digest: `sha256:${sha256(zip)}`,
      },
      {
        name: 'latest-mac.json',
        size: manifest.length,
        browser_download_url: `${github.url}/download/${version}/latest-mac.json`,
      },
    ],
  })
}

let github: FakeGitHub
let dir: string
let statuses: UpdateStatus[]
beforeEach(async () => {
  github = await fakeGitHub()
  dir = mkdtempSync(join(tmpdir(), 'baton-updates-'))
  statuses = []
})
afterEach(async () => {
  vi.useRealTimers()
  await github.close()
  rmSync(dir, { recursive: true, force: true })
})

function updater(options: Partial<UpdaterOptions> = {}) {
  return createUpdater({
    version: '0.4.0',
    arch: 'arm64',
    dir,
    apiUrl: github.url,
    repo: 'o/r',
    unavailable: async () => undefined,
    verify: async () => undefined,
    stage: async () => undefined,
    install: () => undefined,
    onStatus: (status) => statuses.push(status),
    ...options,
  })
}

const preferences = (extra: Partial<UpdatePreferences> = {}): UpdatePreferences => ({
  ...DEFAULT_PREFERENCES,
  ...extra,
})

describe('updater', () => {
  it('says the app is up to date when there is nothing newer, asking GitHub anonymously', async () => {
    publish(github, '0.4.0')
    const updates = updater()
    await updates.check(true)
    expect(updates.status).toMatchObject({ state: 'up-to-date', manual: true })
    const [asked] = github.requests
    expect(asked?.path).toBe('/repos/o/r/releases/latest')
    expect(asked?.headers['user-agent']).toBe('Batonstand/0.4.0')
    expect(asked?.headers.authorization).toBeUndefined()
  })

  it('downloads a newer version, checks it, and hands it to macOS’s updater', async () => {
    publish(github, '0.5.0')
    const verify = vi.fn(async () => undefined)
    const stage = vi.fn(async () => undefined)
    const install = vi.fn()
    const updates = updater({ verify, stage, install })
    updates.configure(preferences())
    await updates.check(false)

    expect(updates.status).toMatchObject({ state: 'ready', release: { version: '0.5.0' } })
    expect(statuses.map((status) => status.state)).toContain('downloading')
    const zip = join(dir, 'Batonstand-0.5.0-arm64.zip')
    expect(verify).toHaveBeenCalledWith(zip, '0.5.0')
    expect(stage).toHaveBeenCalledWith(zip)
    // macOS's updater has its own copy.
    expect(readdirSync(dir)).toEqual([])

    updates.install()
    expect(install).toHaveBeenCalledOnce()
  })

  it('clears what an earlier try left, with the host’s way of deleting', async () => {
    publish(github, '0.5.0')
    mkdirSync(join(dir, 'check-left/Batonstand.app/Contents/Resources'), { recursive: true })
    writeFileSync(join(dir, 'check-left/Batonstand.app/Contents/Resources/app.asar'), 'asar')
    const remove = vi.fn((path: string) => rm(path, { recursive: true, force: true }))
    const updates = updater({ remove })
    updates.configure(preferences())
    await updates.check(false)

    expect(updates.status).toMatchObject({ state: 'ready', release: { version: '0.5.0' } })
    expect(remove).toHaveBeenCalledWith(join(dir, 'check-left'))
    expect(readdirSync(dir)).toEqual([])
  })

  it('rejects a corrupted download, deletes it, and links to the release', async () => {
    // One bit flipped.
    publish(github, '0.5.0', { served: (zip) => zip.fill((zip[100] ?? 0) ^ 1, 100, 101) })
    const stage = vi.fn(async () => undefined)
    const updates = updater({ stage })
    updates.configure(preferences())
    await updates.check(false)

    expect(updates.status).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('SHA-256'),
      release: { version: '0.5.0', url: `${github.url}/releases/tag/v0.5.0` },
    })
    expect(stage).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
  })

  it('rejects a download that is cut short or too long', async () => {
    publish(github, '0.5.0', { served: (zip) => zip.subarray(0, 100) })
    const short = updater()
    short.configure(preferences())
    await short.check(false)
    expect(short.status).toMatchObject({ state: 'failed', message: /smaller/ })
    short.stop()

    publish(github, '0.6.0', { served: (zip) => Buffer.concat([zip, Buffer.from('more')]) })
    const long = updater()
    long.configure(preferences())
    await long.check(false)
    expect(long.status).toMatchObject({ state: 'failed', message: /bigger/ })
    long.stop()
  })

  it('doesn’t install what fails the signature checks', async () => {
    publish(github, '0.5.0')
    const stage = vi.fn(async () => undefined)
    const updates = updater({
      verify: async () => {
        throw new Error('Gatekeeper doesn’t accept the new version')
      },
      stage,
    })
    updates.configure(preferences())
    await updates.check(false)
    expect(updates.status).toMatchObject({ state: 'failed', message: /Gatekeeper/ })
    expect(stage).not.toHaveBeenCalled()
  })

  it('asks before downloading when automatic downloads are off', async () => {
    publish(github, '0.5.0')
    const updates = updater()
    updates.configure(preferences({ autoDownload: false }))
    await updates.check(false)
    expect(updates.status).toMatchObject({ state: 'available', release: { version: '0.5.0' } })

    await updates.download()
    expect(updates.status.state).toBe('ready')
  })

  it('passes over a skipped version, unless the user checks by hand', async () => {
    publish(github, '0.5.0')
    const updates = updater()
    updates.configure(preferences({ skipped: '0.5.0', autoDownload: false }))
    await updates.check(false)
    expect(updates.status.state).toBe('up-to-date')
    await updates.check(true)
    expect(updates.status.state).toBe('available')
  })

  it('offers pre-releases on the beta channel only', async () => {
    publish(github, '0.5.0')
    publish(github, '0.6.0-beta.1', { prerelease: true })
    const updates = updater()
    updates.configure(preferences({ autoDownload: false }))
    await updates.check(false)
    expect(updates.status).toMatchObject({ release: { version: '0.5.0' } })

    const beta = updater()
    beta.configure(preferences({ autoDownload: false, channel: 'beta' }))
    await beta.check(false)
    expect(beta.status).toMatchObject({ release: { version: '0.6.0-beta.1' } })
    updates.stop()
    beta.stop()
  })

  it('asks GitHub with the ETag it was given, so an unchanged answer is free', async () => {
    const updates = updater()
    publish(github, '0.4.0')
    await updates.check(true)
    await updates.check(true)
    expect(github.requests.map((request) => request.headers['if-none-match'])).toEqual([
      undefined,
      expect.stringMatching(/^".+"$/),
    ])
    expect(updates.status.state).toBe('up-to-date')
  })

  it('keeps quiet when a background check fails, and says so when the user asked', async () => {
    const updates = updater({ apiUrl: 'http://127.0.0.1:1' })
    updates.configure(preferences())
    await updates.check(false)
    expect(updates.status.state).toBe('idle')
    await updates.check(true)
    expect(updates.status).toMatchObject({ state: 'failed', release: null, manual: true })
  })

  it('says why a copy that can’t update itself won’t', async () => {
    publish(github, '0.5.0')
    const updates = updater({ unavailable: async () => 'Development builds don’t update.' })
    await vi.waitFor(() => expect(updates.status.state).toBe('unavailable'))
    await updates.check(true)
    expect(updates.status).toEqual({
      state: 'unavailable',
      reason: 'Development builds don’t update.',
      manual: true,
    })
    expect(github.requests).toEqual([])
  })

  it('looks soon after it has the settings, then every six hours, unless turned off', async () => {
    vi.useFakeTimers()
    publish(github, '0.4.0')
    const updates = updater()
    updates.configure(preferences({ checks: false }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(github.requests).toEqual([])

    updates.configure(preferences())
    await vi.advanceTimersByTimeAsync(2000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(github.requests).toHaveLength(1))
    updates.stop()
  })
})
