import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a workspace's changes in the right panel, one file's
 * diff in the main area, viewed marks, the uncommitted scope, and a large diff scrolling
 * smoothly.
 */
let app: RunningApp
let page: Page
let workspace: string
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-diff-')))
const userData = join(fixtures, 'user-data')
const violations: string[] = []

const LINES = 6000
/** A few thousand lines of TypeScript, some of them long enough to wrap. */
const source = (change: (line: string, n: number) => string = (line) => line) => {
  const lines = Array.from({ length: LINES }, (_, i) => {
    const note = i % 40 === 0 ? ` // ${'a long remark that wraps '.repeat(8)}` : ''
    return change(`export const value${i}: number = ${i}${note}`, i)
  })
  return `${lines.join('\n')}\n`
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', [
    '-C',
    cwd,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    ...args,
  ])
const put = (path: string, content: string | Buffer) => {
  mkdirSync(join(workspace, path, '..'), { recursive: true })
  writeFileSync(join(workspace, path), content)
}

const launch = async () => {
  app = await launchApp({ userData })
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
}
const openWorkspace = () =>
  page.locator('[data-repo="loom"] [data-state="ready"] button[data-row]').click()

beforeAll(async () => {
  mkdirSync(userData)
  const repo = join(fixtures, 'loom')
  mkdirSync(repo)
  writeFileSync(join(repo, 'big.ts'), source())
  writeFileSync(join(repo, 'keep.md'), '# Loom\n\nWeaves.\n')
  writeFileSync(join(repo, 'old.txt'), 'a\nb\nc\nd\ne\n')
  writeFileSync(join(repo, 'gone.txt'), 'bye\n')
  git(repo, 'init', '--quiet', '--initial-branch', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '-m', 'x')
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="loom"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in loom' }).click()
  await page.locator('[data-repo="loom"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  const listed = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
  if (!listed.ok) throw new Error(listed.error.message)
  workspace = listed.value.workspaces[0]?.directoryPath as string
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const panel = () => page.getByRole('region', { name: 'Changes', exact: true })
const rows = () => panel().getByRole('list', { name: 'Changed files' }).getByRole('listitem')
const names = () =>
  rows()
    .locator('button')
    .evaluateAll((all) => all.map((b) => b.getAttribute('data-path')))
const row = (path: string) => panel().locator(`button[data-path="${path}"]`)
const viewedBox = (path: string) => panel().getByRole('checkbox', { name: `Viewed ${path}` })
const diff = () => page.getByTestId('file-diff')
const selected = () => panel().locator('button[aria-current="true"]').getAttribute('data-path')

describe('the diff panel, end to end in the packaged app', () => {
  it('starts empty, then lists changes as they happen', async () => {
    await openWorkspace()
    await panel().getByText('No changes compared with main.').waitFor({ timeout: 20_000 })

    put(
      'big.ts',
      source((line, n) => (n % 3 === 0 ? line.replace('number', 'bigint') : line)),
    )
    put('keep.md', '# Loom\n\nWeaves cloth.\n')
    put('new/file.ts', 'export const fresh = true\n')
    put('logo.bin', Buffer.from([0, 1, 2, 0, 255]))
    git(workspace, 'mv', 'old.txt', 'renamed.txt')
    rmSync(join(workspace, 'gone.txt'))

    await expect
      .poll(names, { timeout: 20_000 })
      .toEqual(['big.ts', 'gone.txt', 'keep.md', 'logo.bin', 'new/file.ts', 'renamed.txt'])
    await expect.poll(() => panel().getByTestId('change-count').textContent()).toBe('6')
    expect(await row('big.ts').textContent()).toContain('+2000 −2000')
    expect(await row('logo.bin').textContent()).toContain('binary')
  }, 60_000)

  it('opens a file’s diff in the main area, highlighted, inline or side by side', async () => {
    await row('keep.md').click()
    await diff().waitFor()
    expect(await page.getByRole('tab', { name: 'keep.md' }).getAttribute('aria-selected')).toBe(
      'true',
    )
    await expect
      .poll(() => diff().locator('[data-change="removed"]').allTextContents())
      .toEqual([expect.stringContaining('Weaves.')])
    expect(await diff().locator('[data-change="added"]').textContent()).toContain('Weaves cloth.')
    expect(await diff().getAttribute('data-mode')).toBe('inline')

    await row('new/file.ts').click()
    // Tokens coloured despite the content security policy.
    await expect
      .poll(() =>
        diff()
          .locator('span[style]')
          .evaluateAll((spans) => new Set(spans.map((s) => getComputedStyle(s).color)).size),
      )
      .toBeGreaterThan(1)

    await row('keep.md').click()
    await page.getByRole('button', { name: 'Side by side' }).click()
    await expect.poll(() => diff().getAttribute('data-mode')).toBe('split')
    const removed = await diff().locator('[data-side="left"][data-change="removed"]').boundingBox()
    const added = await diff().locator('[data-side="right"][data-change="added"]').boundingBox()
    expect(Math.abs((removed?.y ?? 0) - (added?.y ?? 100))).toBeLessThan(2)
    expect(added?.x ?? 0).toBeGreaterThan((removed?.x ?? 0) + 50)

    await row('logo.bin').click()
    await page.getByText('A binary file: there are no lines to show.').waitFor()
    await row('renamed.txt').click()
    await page.getByText('Renamed from old.txt, with the same content.').waitFor()
  }, 60_000)

  it('moves through files with ↑ and ↓, marks them viewed with ⌃V, and opens with ⇧⌘D', async () => {
    await row('keep.md').click()
    await page.keyboard.press('ArrowDown')
    await expect.poll(selected).toBe('logo.bin')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await expect.poll(selected).toBe('gone.txt')
    await page.keyboard.press('Control+v')
    await expect.poll(() => viewedBox('gone.txt').isChecked()).toBe(true)
    await expect.poll(() => panel().getByText('1 of 6 viewed').count()).toBe(1)

    // Escape goes back to the chat; ⇧⌘D opens the diff again at the same file, and closes it.
    await page.keyboard.press('Escape')
    await diff().waitFor({ state: 'detached' })
    await app.clickMenuItem('toggle-diff')
    await expect.poll(selected).toBe('gone.txt')
    await page.keyboard.press('ArrowDown')
    await expect.poll(selected).toBe('keep.md')
    await app.clickMenuItem('toggle-diff')
    await diff().waitFor({ state: 'detached' })

    // A viewed file that changes again needs another look.
    await viewedBox('keep.md').click()
    await expect.poll(() => viewedBox('keep.md').isChecked()).toBe(true)
    put('keep.md', '# Loom\n\nWeaves more cloth.\n')
    await expect.poll(() => viewedBox('keep.md').isChecked(), { timeout: 20_000 }).toBe(false)
    expect(await viewedBox('gone.txt').isChecked()).toBe(true)
  }, 60_000)

  it('shows only uncommitted changes when asked, and filters by path', async () => {
    git(workspace, 'add', 'keep.md', 'new')
    git(workspace, 'commit', '--quiet', '-m', 'Part')
    const toggle = panel().getByRole('button', { name: 'Uncommitted' })
    await toggle.click()
    await expect.poll(names, { timeout: 20_000 }).toEqual(['big.ts', 'gone.txt', 'logo.bin'])
    // The commit took the staged rename with it; the rest still differs from the target.
    await toggle.click()
    await expect.poll(() => rows().count()).toBe(6)
    await panel().getByRole('searchbox', { name: 'Filter files' }).fill('TXT')
    await expect.poll(names).toEqual(['gone.txt', 'renamed.txt'])
    await panel().getByRole('searchbox', { name: 'Filter files' }).fill('')
  }, 60_000)

  it.each(['Inline', 'Side by side'])(
    'scrolls a diff of thousands of lines smoothly (%s)',
    async (mode) => {
      await row('keep.md').click()
      await page.getByRole('button', { name: mode }).click()
      const opened = Date.now()
      await row('big.ts').click()
      await diff().getByText('value0:', { exact: false }).first().waitFor()
      const openMs = Date.now() - opened
      // Scrolled from top to bottom, most of a screen a frame, while highlighting fills in.
      const result = await page.getByTestId('diff-scroll').evaluate(async (scroller) => {
        const frames: number[] = []
        let last = performance.now()
        const step = scroller.clientHeight * 0.8
        while (scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1) {
          scroller.scrollTop += step
          await new Promise(requestAnimationFrame)
          const now = performance.now()
          frames.push(now - last)
          last = now
          if (frames.length > 5000) break
        }
        const sorted = [...frames].sort((a, b) => a - b)
        const at = (share: number) =>
          Math.round(sorted[Math.floor(share * (sorted.length - 1))] ?? 0)
        return {
          rows: scroller.querySelectorAll('[data-change]').length,
          frames: frames.length,
          median: at(0.5),
          p95: at(0.95),
          worst: at(1),
          atEnd: scroller.textContent?.includes(`value${6000 - 1}:`) ?? false,
        }
      })
      const gpu = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))
      console.log(`[diff] ${mode}: opened in ${openMs} ms`, { ...result, gpu })
      expect(result.rows).toBeGreaterThanOrEqual(4000)
      expect(result.atEnd).toBe(true)
      // Generous limits, to catch a freeze: a virtual Mac pauses now and then by itself.
      expect(openMs).toBeLessThan(6000)
      expect(result.frames).toBeGreaterThan(50)
      // Frame times only mean something with a GPU to draw with. On a virtual Mac without one
      // they differ several times over between runs of the same code.
      if (gpu) {
        expect(result.median).toBeLessThanOrEqual(20)
        expect(result.p95).toBeLessThanOrEqual(50)
        expect(result.worst).toBeLessThanOrEqual(500)
      }
      await page.screenshot({
        path: join(process.env.BATON_SCREENSHOTS ?? userData, `diff-${mode}.png`),
      })
    },
    90_000,
  )

  it('keeps listing while files keep changing', async () => {
    let n = 0
    const timer = setInterval(() => put(`churn/${n++}.txt`, 'x\n'), 100)
    try {
      // New files appear during the changes, not only once they stop.
      await expect.poll(() => rows().count(), { timeout: 15_000 }).toBeGreaterThan(30)
    } finally {
      clearInterval(timer)
    }
    await expect.poll(() => rows().count(), { timeout: 15_000 }).toBe(6 + n)
    rmSync(join(workspace, 'churn'), { recursive: true })
    await expect.poll(() => rows().count(), { timeout: 15_000 }).toBe(6)
  }, 60_000)

  it('keeps viewed marks, the scope and the layout over a restart', async () => {
    await panel().getByRole('button', { name: 'Uncommitted' }).click()
    await app.close()
    await launch()
    await openWorkspace()
    await expect.poll(names, { timeout: 20_000 }).toEqual(['big.ts', 'gone.txt', 'logo.bin'])
    expect(await viewedBox('gone.txt').isChecked()).toBe(true)
    expect(
      await panel().getByRole('button', { name: 'Uncommitted' }).getAttribute('aria-pressed'),
    ).toBe('true')
    await row('big.ts').click()
    await expect.poll(() => diff().getAttribute('data-mode')).toBe('split')
    expect(violations).toEqual([])
  }, 90_000)
})
