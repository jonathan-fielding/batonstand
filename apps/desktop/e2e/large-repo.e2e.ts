import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Quick open stays responsive on a repository with 100,000 files. Slow to set
 * up, so it runs only when asked: `BATON_E2E_LARGE=1`.
 */
const ASKED = process.env.BATON_E2E_LARGE === '1'
/** Longest a keystroke may wait for its results, once the files are listed. */
const KEYSTROKE_MS = 500

let app: RunningApp
let page: Page
const fixtures = ASKED ? realpathSync(mkdtempSync(join(tmpdir(), 'baton-large-'))) : ''

/** 100,000 small files: 5 areas × 40 packages × 20 folders × 25 files. */
function makeFiles(root: string) {
  const areas = ['apps', 'packages', 'services', 'libs', 'tools']
  const words = [
    'button',
    'modal',
    'user',
    'session',
    'workspace',
    'render',
    'store',
    'query',
    'index',
    'config',
    'server',
    'client',
    'list',
    'item',
    'form',
    'table',
    'chart',
    'auth',
    'token',
    'cache',
  ]
  const word = (n: number) => words[n % words.length] as string
  let count = 0
  for (const area of areas) {
    for (let p = 0; p < 40; p++) {
      for (let d = 0; d < 20; d++) {
        const folder = join(root, area, `${word(p)}-${p}`, 'src', word(d))
        mkdirSync(folder, { recursive: true })
        for (let f = 0; f < 25; f++) {
          const other = word(f * 7 + p)
          const name = `${word(f + d)}${other.charAt(0).toUpperCase()}${other.slice(1)}${f}.ts`
          writeFileSync(join(folder, name), `export const v${count} = ${count}\n`)
          count++
        }
      }
    }
  }
}

describe.skipIf(!ASKED)('quick open on 100,000 files', () => {
  beforeAll(async () => {
    const userData = join(fixtures, 'user-data')
    const repo = join(fixtures, 'huge')
    mkdirSync(userData)
    makeFiles(repo)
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
    git('add', '-A')
    git('commit', '--quiet', '-m', 'x')
    app = await launchApp({ userData })
    page = app.page
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await app.setPickedFolder(repo)
    await app.clickMenuItem('add-repository')
    await page.locator('[data-repo="huge"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in huge' }).click()
    const row = page.locator('[data-repo="huge"] [data-state="ready"] button[data-row]')
    await row.waitFor({ timeout: 300_000 })
    await row.click()
  }, 480_000)

  afterAll(async () => {
    await app?.close()
    rmSync(fixtures, { recursive: true, force: true })
  }, 120_000)

  it('shows results for each keystroke quickly, and never stalls the window', async () => {
    const dialog = page.getByTestId('quick-open-dialog')
    const input = dialog.locator('[cmdk-input]')
    const current = dialog.locator('[cmdk-list][data-current="true"]')
    const first = performance.now()
    await app.clickMenuItem('quick-open')
    await current.locator('[cmdk-item]').first().waitFor({ timeout: 30_000 })
    console.log(`first listing: ${Math.round(performance.now() - first)} ms`)

    // The longest the page's own thread was ever busy while typing.
    await page.evaluate(() => {
      const state = window as unknown as { longest: number }
      state.longest = 0
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longest = Math.max(state.longest, entry.duration)
        }
      }).observe({ type: 'longtask' })
    })
    const times: number[] = []
    for (const key of 'appsusersessioncacheindex9') {
      const start = performance.now()
      await input.press(key)
      await current.waitFor({ timeout: 10_000 })
      times.push(Math.round(performance.now() - start))
      // Long enough that the listing is renewed along the way.
      await page.waitForTimeout(150)
    }
    const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest)
    console.log(`keystrokes (ms): ${times.join(' ')}`)
    console.log(`longest task in the page: ${Math.round(longest)} ms`)
    expect(Math.max(...times)).toBeLessThan(KEYSTROKE_MS)
    expect(longest).toBeLessThan(200)

    // Typed all at once, the last results still come.
    await input.fill('')
    await input.pressSequentially('buttonmodal', { delay: 20 })
    const start = performance.now()
    await current.locator('[cmdk-item]').first().waitFor()
    console.log(`after typing fast: ${Math.round(performance.now() - start)} ms`)
    expect(performance.now() - start).toBeLessThan(2000)
  }, 90_000)

  it('keeps the backend answering while it ranks', async () => {
    const answer = await page.evaluate(async () => {
      const listed = await window.api.invoke('workspaces.list', {})
      const workspaceId = listed.ok ? listed.value.workspaces[0]?.id : undefined
      if (!workspaceId) return undefined
      const ranking = Array.from({ length: 20 }, (_, n) =>
        window.api.invoke('files.search', { workspaceId, query: `sessioncache${n}` }),
      )
      const start = performance.now()
      await window.api.invoke('sections.list', {})
      const waited = performance.now() - start
      await Promise.all(ranking)
      return { waited, all: performance.now() - start }
    })
    console.log(`another command meanwhile: ${JSON.stringify(answer)}`)
    expect(answer?.waited).toBeLessThan(200)
  })
})
