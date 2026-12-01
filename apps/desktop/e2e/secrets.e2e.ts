import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

// launchApp uses Chromium's mock keychain: safeStorage still encrypts, but with a fixed key
// instead of a Keychain item.
const userData = mkdtempSync(join(tmpdir(), 'baton-secrets-e2e-'))
const secret = `baton-test-${randomUUID()}`

let app: RunningApp | undefined
afterAll(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true })
})

const start = async () => {
  app = await launchApp({ userData })
  await backendPid(app.page)
  return app
}
const invoke = (running: RunningApp, command: 'secrets.status' | 'secrets.delete', key: string) =>
  running.page.evaluate(({ command, key }) => window.api.invoke(command, { key }), { command, key })

/** Every regular file under the data folder (Chromium also leaves symlinks there). */
const allFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => join(dir, name))
    .filter((path) => lstatSync(path).isFile())

describe('secrets, end to end in the packaged app', () => {
  it('stores a secret that survives a restart', async () => {
    let running = await start()
    const set = await running.page.evaluate(
      (value) => window.api.invoke('secrets.set', { key: 'e2e.token', value }),
      secret,
    )
    expect(set).toEqual({ ok: true, value: {} })
    expect(await invoke(running, 'secrets.status', 'e2e.token')).toEqual({
      ok: true,
      value: { status: 'set' },
    })
    await running.close()
    app = undefined

    running = await start()
    // `set` means it decrypted, not just that an entry exists.
    expect(await invoke(running, 'secrets.status', 'e2e.token')).toEqual({
      ok: true,
      value: { status: 'set' },
    })
    expect(await invoke(running, 'secrets.status', 'e2e.other')).toEqual({
      ok: true,
      value: { status: 'unset' },
    })
  }, 60_000)

  it('keeps it out of the database, the logs and every other file, in plain text', () => {
    expect(existsSync(join(userData, 'batonstand.db'))).toBe(true)
    expect(existsSync(join(userData, 'secrets.json'))).toBe(true)
    expect(statSync(join(userData, 'secrets.json')).mode & 0o777).toBe(0o600)
    const containing = allFiles(userData).filter((path) => readFileSync(path).includes(secret))
    expect(containing).toEqual([])
    expect(app?.output()).not.toContain(secret)
  })

  it('cannot be read back from a window, and can be deleted', async () => {
    if (!app) throw new Error('app not running')
    const read = await app.page.evaluate(() =>
      // @ts-expect-error there is no secrets.get command for windows
      window.api.invoke('secrets.get', { key: 'e2e.token' }),
    )
    expect(read).toMatchObject({ ok: false })
    expect(await invoke(app, 'secrets.delete', 'e2e.token')).toEqual({ ok: true, value: {} })
    expect(await invoke(app, 'secrets.status', 'e2e.token')).toEqual({
      ok: true,
      value: { status: 'unset' },
    })
  })
})
