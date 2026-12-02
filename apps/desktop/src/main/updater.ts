import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type { UpdatePreferences, UpdateStatus } from '@batonstand/protocol'
import {
  chooseDownload,
  describeRelease,
  GitHubRelease,
  MANIFEST_NAME,
  newestRelease,
  UpdateManifest,
  versionOf,
} from './update-releases.ts'

/**
 * The app's updates, from GitHub Releases: looks at startup and every six hours, downloads the
 * newer version's zip, checks its SHA-256 against the release's manifest, then has `verify`
 * check its code signature before `stage` hands it to macOS's updater. It's installed when the
 * app restarts or quits.
 *
 * Only GitHub is asked, anonymously, and only the app's version is sent (in the User-Agent).
 */

/** The repository whose releases are the app's. */
export const RELEASES_REPO = 'jonathan-fielding/batonstand'

/** After launch, so starting up isn't slowed. */
const FIRST_CHECK_MS = 15_000
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
const API_TIMEOUT_MS = 30_000
/** A manifest is a few lines; anything bigger isn't one. */
const MAX_MANIFEST_BYTES = 64 * 1024

export const DEFAULT_PREFERENCES: UpdatePreferences = {
  checks: true,
  autoDownload: true,
  channel: 'stable',
  skipped: null,
}

export interface UpdaterOptions {
  /** The running version. */
  version: string
  /** `arm64` or `x64`: whose zip to download. */
  arch: string
  /** Where downloads go; emptied before each one. */
  dir: string
  /** GitHub's API; a local fake in tests. */
  apiUrl?: string
  repo?: string
  /**
   * Why this copy can't update itself (a development build, not signed with a Developer ID,
   * run from the disk image), or undefined when it can.
   */
  unavailable: () => Promise<string | undefined>
  /**
   * Deletes a file or folder and all in it. In Electron's main process `fs` treats `.asar` files
   * as folders, so `fs.rm` can't delete a downloaded app; the host passes one that can.
   */
  remove?: (path: string) => Promise<void>
  /** Checks the downloaded zip holds a properly signed app of `version`; throws if not. */
  verify: (zipPath: string, version: string) => Promise<void>
  /** Gives the checked zip to macOS's updater, which installs it on the next quit. */
  stage: (zipPath: string) => Promise<void>
  /** Quits and starts the new version. */
  install: () => void
  onStatus: (status: UpdateStatus) => void
  fetch?: typeof fetch
}

export type Updater = ReturnType<typeof createUpdater>

export function createUpdater(options: UpdaterOptions) {
  const fetchImpl = options.fetch ?? fetch
  const remove = options.remove ?? ((path: string) => rm(path, { recursive: true, force: true }))
  const apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '')
  const repo = options.repo ?? RELEASES_REPO
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `Batonstand/${options.version}`,
    'X-GitHub-Api-Version': '2022-11-28',
  }

  let status: UpdateStatus = { state: 'idle', checkedAt: null }
  let preferences: UpdatePreferences | undefined
  /** The release found, for downloading it. */
  let found: GitHubRelease | undefined
  let checking: Promise<void> | undefined
  let firstCheck: ReturnType<typeof setTimeout> | undefined
  let everyFewHours: ReturnType<typeof setInterval> | undefined
  /** What GitHub last answered for each URL, so an unchanged answer costs nothing. */
  const cached = new Map<string, { etag: string; body: unknown }>()
  const unavailable = options.unavailable().catch((error: Error) => {
    console.warn('[updates] couldn’t tell whether this copy can update itself:', error.message)
    return 'Batonstand couldn’t tell whether this copy can update itself.'
  })

  const set = (next: UpdateStatus) => {
    status = next
    options.onStatus(next)
  }
  // A copy that can't update itself says so from the start, for Settings.
  void unavailable.then((reason) => {
    if (reason && status.state === 'idle') set({ state: 'unavailable', reason, manual: false })
  })
  const busy = () => status.state === 'downloading' || status.state === 'ready'

  async function getJson(url: string): Promise<unknown> {
    const previous = cached.get(url)
    const response = await fetchImpl(url, {
      headers: previous ? { ...headers, 'If-None-Match': previous.etag } : headers,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })
    if (response.status === 304 && previous) return previous.body
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${url}`)
    const body: unknown = await response.json()
    const etag = response.headers.get('etag')
    if (etag) cached.set(url, { etag, body })
    return body
  }

  /** The releases to choose from, on the channel chosen. */
  async function releases(channel: UpdatePreferences['channel']): Promise<GitHubRelease[]> {
    const base = `${apiUrl}/repos/${repo}/releases`
    if (channel === 'stable') {
      // Never a draft or a pre-release.
      const latest = await getJson(`${base}/latest`)
      return latest === undefined ? [] : [GitHubRelease.parse(latest)]
    }
    const listed = await getJson(`${base}?per_page=30`)
    return listed === undefined ? [] : GitHubRelease.array().parse(listed)
  }

  async function runCheck(manual: boolean): Promise<void> {
    const reason = await unavailable
    if (reason) {
      set({ state: 'unavailable', reason, manual })
      return
    }
    if (busy()) {
      // Already on its way: say so again for whoever asked.
      if (manual) set(status)
      return
    }
    // Asked for before the window has given the settings: the usual ones.
    const prefs = preferences ?? (manual ? DEFAULT_PREFERENCES : undefined)
    if (!prefs) return
    const before = status
    set({ state: 'checking', manual })
    try {
      const release = newestRelease(await releases(prefs.channel), options.version, prefs.channel)
      const checkedAt = Date.now()
      const version = release && versionOf(release.tag_name)
      if (!release || !version || (!manual && version === prefs.skipped)) {
        if (release) console.log(`[updates] ${version} is out; skipped by the user`)
        set({ state: 'up-to-date', checkedAt, manual })
        return
      }
      console.log(`[updates] ${version} is out (running ${options.version})`)
      found = release
      if (prefs.autoDownload) await download()
      else set({ state: 'available', release: describeRelease(release) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn('[updates] couldn’t check for updates:', message)
      if (manual) set({ state: 'failed', message: 'Couldn’t reach GitHub.', release: null, manual })
      else if (before.state === 'checking') set({ state: 'idle', checkedAt: null })
      // A failed look in the background changes nothing on screen; it's tried again later.
      else set(before)
    }
  }

  async function emptyDir(): Promise<void> {
    await mkdir(options.dir, { recursive: true })
    for (const name of await readdir(options.dir)) {
      await remove(join(options.dir, name))
    }
  }

  async function getManifest(release: GitHubRelease): Promise<UpdateManifest> {
    const asset = release.assets.find((one) => one.name === MANIFEST_NAME)
    if (!asset) throw new Error(`The release has no ${MANIFEST_NAME}`)
    if (asset.size > MAX_MANIFEST_BYTES) throw new Error(`${MANIFEST_NAME} is too big`)
    const response = await fetchImpl(asset.browser_download_url, {
      headers: { 'User-Agent': headers['User-Agent'] },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Downloading ${MANIFEST_NAME}: ${response.status}`)
    return UpdateManifest.parse(await response.json())
  }

  async function download(): Promise<void> {
    const release = found
    if (!release || busy()) return
    const shown = describeRelease(release)
    set({ state: 'downloading', release: shown, progress: 0 })
    try {
      await emptyDir()
      const file = chooseDownload(release, await getManifest(release), options.arch)
      const partial = join(options.dir, `${file.name}.partial`)
      const zip = join(options.dir, file.name)
      const response = await fetchImpl(file.url, {
        headers: { 'User-Agent': headers['User-Agent'] },
      })
      if (!response.ok || !response.body) {
        throw new Error(`Downloading ${file.name}: ${response.status}`)
      }
      const hash = createHash('sha256')
      let received = 0
      let shownProgress = 0
      await pipeline(
        Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            received += chunk.length
            if (received > file.size) throw new Error(`${file.name} is bigger than it should be`)
            hash.update(chunk)
            const progress = received / file.size
            // Every percent is plenty.
            if (progress - shownProgress >= 0.01) {
              shownProgress = progress
              set({ state: 'downloading', release: shown, progress })
            }
            yield chunk
          }
        },
        createWriteStream(partial),
      )
      if (received !== file.size) throw new Error(`${file.name} is smaller than it should be`)
      if (hash.digest('hex') !== file.sha256) {
        throw new Error(`${file.name}’s SHA-256 isn’t the one in the release’s manifest`)
      }
      await rename(partial, zip)
      await options.verify(zip, shown.version)
      await options.stage(zip)
      console.log(`[updates] ${shown.version} is ready to install`)
      set({ state: 'ready', release: shown })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[updates] ${shown.version} couldn’t be downloaded or checked:`, message)
      set({ state: 'failed', message, release: shown, manual: false })
    } finally {
      // Once macOS's updater has it, or it's been refused, the download isn't needed.
      await emptyDir().catch(() => undefined)
    }
  }

  const check = (manual: boolean): Promise<void> => {
    checking ??= runCheck(manual).finally(() => {
      checking = undefined
    })
    return checking
  }

  const stopTimers = () => {
    clearTimeout(firstCheck)
    clearInterval(everyFewHours)
    firstCheck = undefined
    everyFewHours = undefined
  }

  return {
    get status(): UpdateStatus {
      return status
    },
    /** The update settings; the first ones start the checks. */
    configure(next: UpdatePreferences): void {
      const before = preferences
      preferences = next
      if (!next.checks) {
        stopTimers()
        return
      }
      if (before?.checks && before.channel === next.channel) return
      // Turned on, or another channel: look soon, then every few hours.
      stopTimers()
      firstCheck = setTimeout(() => void check(false), before ? 1000 : FIRST_CHECK_MS)
      everyFewHours = setInterval(() => void check(false), CHECK_EVERY_MS)
      firstCheck.unref?.()
      everyFewHours.unref?.()
    },
    /** Looks now. `manual` when the user asked: whatever is found is shown, even skipped. */
    check,
    /** Downloads what was found, when automatic downloads are off. */
    download: () => (status.state === 'available' ? download() : Promise.resolve()),
    install(): void {
      if (status.state === 'ready') options.install()
    },
    stop: stopTimers,
  }
}
