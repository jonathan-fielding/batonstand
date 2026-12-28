import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: choosing a theme recolours the app, its highlighted
 * code and a running terminal without a reload, and the next launch starts in it.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-themes-')))
const userData = join(fixtures, 'user-data')
const zdotdir = join(fixtures, 'zsh')
const violations: string[] = []

const launch = async () => {
  app = await launchApp({
    userData,
    env: { ZDOTDIR: zdotdir, SHELL: '/bin/zsh' },
    // Pixels as the theme says them, not as this Mac's display would.
    args: ['--force-color-profile=srgb'],
  })
  page = app.page
  // Playwright pretends the system is light unless told not to.
  await page.emulateMedia({ colorScheme: null })
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
}

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(zdotdir)
  writeFileSync(join(zdotdir, '.zshrc'), 'PROMPT="ready> "\n')
  const repo = join(fixtures, 'paint')
  mkdirSync(repo)
  writeFileSync(join(repo, 'colours.ts'), 'export const colour = "teal"\n')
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
  git('add', '.')
  git('commit', '--quiet', '-m', 'Files')
  await launch()
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="paint"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in paint' }).click()
  await page.locator('[data-repo="paint"] [data-state="ready"]').waitFor({ timeout: 20_000 })
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  expect(violations).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined

type Rgb = [number, number, number]
const rgb = (hex: string): Rgb =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as Rgb
const css = (hex: string) => `rgb(${rgb(hex).join(', ')})`

/** The pixels of a screenshot: an 8-bit, non-interlaced PNG, as Chromium writes them. */
function pixels(png: Buffer): Rgb[] {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const bytes = png[25] === 6 ? 4 : 3
  const data: Buffer[] = []
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') {
      data.push(png.subarray(at + 8, at + 8 + length))
    }
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * bytes
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const left = x >= bytes ? (out[y * stride + x - bytes] ?? 0) : 0
      const up = y > 0 ? (out[(y - 1) * stride + x] ?? 0) : 0
      const corner = x >= bytes && y > 0 ? (out[(y - 1) * stride + x - bytes] ?? 0) : 0
      const guess = left + up - corner
      const [a, b, c] = [left, up, corner].map((v) => Math.abs(guess - v)) as Rgb
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner
      const add = [0, left, up, (left + up) >> 1, paeth][filter ?? 0] ?? 0
      out[y * stride + x] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + add) & 255
    }
  }
  return Array.from({ length: width * height }, (_, n) => [
    out[n * bytes] ?? 0,
    out[n * bytes + 1] ?? 0,
    out[n * bytes + 2] ?? 0,
  ])
}

const near = (a: Rgb, b: Rgb) => a.every((v, n) => Math.abs(v - (b[n] ?? 0)) <= 3)

const terminal = () => page.getByRole('region', { name: 'Terminals' }).getByTestId('terminal')
/** Whether the terminal's picture has a patch of a colour in it. */
const drawn = async (hex: string) => {
  const png = await terminal().screenshot()
  if (process.env.BATON_SCREENSHOTS) {
    writeFileSync(join(process.env.BATON_SCREENSHOTS, 'terminal-last.png'), png)
  }
  const found = pixels(png).filter((pixel) => near(pixel, rgb(hex)))
  return found.length > 40
}
const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
const themeNow = () => page.evaluate(() => document.documentElement.dataset.theme)
/** The colour of `export` in highlighted code. */
const keyword = (within: string) =>
  page
    .locator(`${within} span`, { hasText: /^export$/ })
    .first()
    .evaluate((element) => getComputedStyle(element).color)

/** What's typed into the dialog in front. Filling waits for it: keys typed sooner go elsewhere. */
const search = () => page.locator('dialog [cmdk-input]')

async function toggleTheme() {
  await app.clickMenuItem('command-palette')
  await search().fill('Toggle theme')
  await page.getByRole('option', { name: 'Toggle theme' }).waitFor()
  await page.keyboard.press('Enter')
}

// The default light theme, and Nord.
const LIGHT = { bg: '#ffffff', red: '#cc0000', keyword: '#d73a49' }
const NORD = { bg: '#2e3440', red: '#bf616a', keyword: '#81a1c1' }

describe('themes, end to end in the packaged app', () => {
  it('chooses a theme, and goes light or dark to suit it', async () => {
    // Proof of there being no reload: this goes if the page does.
    await page.evaluate(() => Object.assign(window, { sameDocument: true }))
    await app.clickMenuItem('open-settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    const settings = page.getByRole('region', { name: 'Appearance' })
    // The seven built-in themes: no light/dark/system choice.
    expect(await settings.getByRole('radio').count()).toBe(7)
    expect(await settings.getByRole('radio', { name: 'System' }).count()).toBe(0)
    expect(await settings.getByRole('img', { name: /^Hard to read/ }).count()).toBe(0)
    // The three light themes first, then the four dark ones.
    const labels = await settings
      .getByRole('group', { name: 'Theme' })
      .getByRole('radio')
      .evaluateAll((radios) => radios.map((radio) => radio.getAttribute('aria-label')))
    const light = ['Batonstand Light', 'Catppuccin Latte', 'Gruvbox Light']
    expect(labels.slice(0, 3).sort()).toEqual(light)
    expect(labels.slice(3)).not.toEqual(expect.arrayContaining(light))

    await settings.locator('label', { hasText: 'Batonstand Light' }).click()
    await expect.poll(background).toBe(css(LIGHT.bg))
    await expect.poll(() => keyword('[data-testid="theme-preview"]')).toBe(css(LIGHT.keyword))
    await shot('appearance-light')

    // One click on a dark theme makes the app dark in it.
    await settings.locator('label', { hasText: 'Nord' }).click()
    await expect.poll(() => settings.getByRole('radio', { name: 'Nord' }).isChecked()).toBe(true)
    await expect.poll(background).toBe(css(NORD.bg))
    await expect.poll(() => keyword('[data-testid="theme-preview"]')).toBe(css(NORD.keyword))
    expect(await themeNow()).toBe('@batonstand/theme-nord/nord')
    // macOS's own parts follow too.
    await expect
      .poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
      .toBe(true)
    await shot('appearance-nord')
  })

  it('recolours code and a running terminal as the theme changes, without a reload', async () => {
    await page.locator('[data-repo="paint"] [data-state="ready"] button[data-row]').click()
    await app.clickMenuItem('toggle-terminal')
    await terminal().waitFor()
    await terminal().click()
    await page.keyboard.type('clear; printf "\\033[41m%60s\\033[0m\\n" ""')
    await page.keyboard.press('Enter')
    await expect.poll(() => drawn(NORD.red), { timeout: 20_000 }).toBe(true)
    expect(await drawn(NORD.bg)).toBe(true)

    await app.clickMenuItem('quick-open')
    await search().fill('colours')
    await page.getByRole('option', { name: /colours\.ts/ }).waitFor()
    await page.keyboard.press('Enter')
    const file = '[data-testid="file-text"]'
    await expect.poll(() => keyword(file)).toBe(css(NORD.keyword))
    await shot('workspace-nord')

    await toggleTheme()
    await expect.poll(background).toBe(css(LIGHT.bg))
    await expect.poll(() => keyword(file)).toBe(css(LIGHT.keyword))
    await expect.poll(() => drawn(LIGHT.red)).toBe(true)
    expect(await drawn(LIGHT.bg)).toBe(true)
    expect(await drawn(NORD.bg)).toBe(false)
    await shot('workspace-light')

    await toggleTheme()
    await expect.poll(() => keyword(file)).toBe(css(NORD.keyword))
    await expect.poll(() => drawn(NORD.red)).toBe(true)
    expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true)
  }, 60_000)

  it('draws the Dashboard and a change page in the theme: light text on dark, dark on light', async () => {
    // A change needs two repositories to be a card of its own.
    const press = join(fixtures, 'press')
    mkdirSync(press)
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        press,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=t@example.invalid',
        ...args,
      ])
    git('init', '--quiet', '--initial-branch', 'main')
    git('commit', '--quiet', '--allow-empty', '-m', 'x')
    await app.setPickedFolder(press)
    await app.clickMenuItem('add-repository')
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const repos = await window.api.invoke('repos.list', {})
          return repos.ok ? repos.value.repos.length : 0
        }),
      )
      .toBe(2)
    await page.evaluate(async () => {
      const repos = await window.api.invoke('repos.list', {})
      await window.api.invoke('changes.create', {
        title: 'Weave billing',
        workspaces: (repos.ok ? repos.value.repos : []).map((r) => ({ repoId: r.id })),
      })
    })
    const luminance = async (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => {
          const [r = 0, g = 0, b = 0] = (getComputedStyle(element).color.match(/\d+/g) ?? []).map(
            Number,
          )
          return (0.299 * r + 0.587 * g + 0.114 * b) / 255
        })
    await page
      .getByTestId('sidebar')
      .getByRole('button', { name: 'Dashboard', exact: true })
      .click()
    const card = page.locator('li[data-card="Weave billing"] button').first()
    await card.waitFor()
    expect(
      await luminance('li[data-card="Weave billing"] button span.font-medium'),
    ).toBeGreaterThan(0.5)
    await shot('dashboard-nord')
    await card.click()
    await page.locator('[data-change-page]').waitFor()
    expect(await luminance('[data-change-page] [aria-label="Change name"]')).toBeGreaterThan(0.5)
    await shot('change-nord')
    await toggleTheme()
    await expect.poll(background).toBe(css(LIGHT.bg))
    expect(await luminance('[data-change-page] [aria-label="Change name"]')).toBeLessThan(0.5)
    await shot('change-light')
    await toggleTheme()
    await expect.poll(background).toBe(css(NORD.bg))
  }, 60_000)

  it('starts in the chosen theme the next time', async () => {
    await expect
      .poll(() => readFileSync(join(userData, 'appearance.json'), 'utf8'))
      .toContain(NORD.bg)
    await app.close()
    await launch()
    // Before the backend has answered, from what the page remembered.
    expect(await background()).toBe(css(NORD.bg))
    await expect.poll(themeNow).toBe('@batonstand/theme-nord/nord')
  }, 60_000)
})
