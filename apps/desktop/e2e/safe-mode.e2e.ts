import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeRegistry, extensionPackage, themePackage } from '@batonstand/backend/fake-npm'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type LaunchOptions, launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a theme and an extension from a stand-in npm
 * registry: safe mode starts the app with every extension off, and only its own themes. Also
 * leaving it, and Settings' switch that disables every extension.
 */
let app: RunningApp
let page: Page
let npm: Awaited<ReturnType<typeof createFakeRegistry>>
const userData = mkdtempSync(join(tmpdir(), 'baton-safe-mode-'))
/** A line from the extension each time it starts, written by itself. */
const marker = join(userData, 'beacon-starts')

const HOST = `
import { appendFileSync } from 'node:fs'
export function activate(ctx) {
  appendFileSync(${JSON.stringify(marker)}, process.pid + '\\n')
  ctx.commands.register('hello', () => ctx.ui.toast('Hello'))
}
`
const MIDNIGHT = 'rgb(16, 32, 48)'

async function launch(options: LaunchOptions = {}) {
  await app?.close()
  app = await launchApp({ userData, ...options })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}

const starts = () => readFileSync(marker, 'utf8').split('\n').filter(Boolean).length
const settings = () =>
  page.getByRole('region', { name: /^(Find plugins|Installed plugins|Plugin options)$/ })
const dialog = () => page.getByRole('dialog')
const installed = (name: string) =>
  page.getByRole('region', { name: 'Installed' }).locator(`[data-plugin="${name}"]`)
const openSettingsPage = async (name: string) => {
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name, exact: true })
    .click()
}
const beacon = () => page.getByRole('button', { name: 'Beacon', exact: true })
const safeNote = () => page.getByText('Safe mode: extensions and installed themes are off')
const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
const asked = () =>
  page.evaluate(async () => {
    const [extensions, themes] = await Promise.all([
      window.api.invoke('extensions.list', {}),
      window.api.invoke('themes.list', {}),
    ])
    return {
      extensions: extensions.ok ? extensions.value.extensions.map((one) => one.name) : ['?'],
      midnight: themes.ok ? JSON.stringify(themes.value).includes('Midnight') : undefined,
    }
  })

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined

beforeAll(async () => {
  appendFileSync(marker, '')
  npm = await createFakeRegistry()
  npm.publish(themePackage('midnight', '1.0.0', { label: 'Midnight', bg: '#102030' }))
  npm.publish(
    extensionPackage('beacon', '1.0.0', {
      main: HOST,
      pages: { 'index.html': '<!doctype html><title>Beacon</title>' },
      activationEvents: ['onStartup'],
      contributes: {
        pages: [{ id: 'main', title: 'Beacon' }],
        sidebar: [{ page: 'main' }],
        commands: [{ id: 'hello', title: 'Beacon: Say hello' }],
      },
    }),
  )
  await launch()
  await openSettingsPage('Plugin options')
  const address = settings().getByRole('textbox', { name: 'Registry address' })
  await address.fill(npm.url)
  await settings().getByRole('button', { name: 'Save' }).click()
  await settings().locator('button:disabled', { hasText: 'Save' }).waitFor()
  for (const name of ['midnight', 'beacon']) {
    await openSettingsPage('Find plugins')
    const field = settings().getByRole('textbox', { name: 'Package name' })
    await field.fill(name)
    await field.press('Enter')
    await dialog().getByRole('button', { name: 'Install' }).click()
    await openSettingsPage('Installed plugins')
    await installed(name).waitFor()
  }
  await openSettingsPage('Appearance')
  const appearance = page.getByRole('region', { name: 'Appearance' })
  await appearance.locator('label', { hasText: 'Midnight' }).click()
}, 90_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  await npm?.close()
  rmSync(userData, { recursive: true, force: true })
})

describe('turning every extension off', () => {
  it('starts with the extension running and its theme in use', async () => {
    await beacon().waitFor()
    await expect.poll(starts).toBe(1)
    await expect.poll(background).toBe(MIDNIGHT)
    expect(await asked()).toEqual({ extensions: ['beacon'], midnight: true })
    expect(await safeNote().count()).toBe(0)
  })

  it('starts in safe mode with every extension off and only the app’s own themes', async () => {
    await launch({ args: ['--safe-mode'] })
    await safeNote().waitFor()
    expect(await asked()).toEqual({ extensions: [], midnight: false })
    expect(await beacon().count()).toBe(0)
    expect(await background()).not.toBe(MIDNIGHT)
    await shot('safe-mode')
    await openSettingsPage('Installed plugins')
    expect(await settings().getByRole('note').textContent()).toContain('Safe mode: no extension')
    await expect
      .poll(() => installed('beacon').textContent())
      .toContain('Not running: extensions are off.')
    // Still there to be turned off or removed.
    expect(await installed('beacon').getByRole('button', { name: 'Remove' }).isEnabled()).toBe(true)
    await shot('safe-mode-settings')
    expect(starts()).toBe(1)
  }, 60_000)

  it('is as it was when opened again', async () => {
    await launch()
    await beacon().waitFor({ timeout: 15_000 })
    await expect.poll(starts).toBe(2)
    await expect.poll(background).toBe(MIDNIGHT)
    expect(await safeNote().count()).toBe(0)
  }, 60_000)

  it('looks for ⌥ as it opens', async () => {
    await launch({ env: { BATON_TEST_KEY_CHECK: '1' } })
    const log = () => readFileSync(join(userData, 'logs/main.log'), 'utf8')
    await expect.poll(log).toContain('[safe-mode] ⌥ not held')
    expect(log()).not.toContain('couldn’t read the keys held')
    await beacon().waitFor({ timeout: 15_000 })
    await expect.poll(starts).toBe(3)
  }, 60_000)

  it('disables every extension from Settings, until switched back', async () => {
    await openSettingsPage('Plugin options')
    const all = settings().getByRole('checkbox', { name: 'Disable all extensions' })
    await all.click()
    await beacon().waitFor({ state: 'detached' })
    await expect.poll(asked).toEqual({ extensions: [], midnight: true })
    await openSettingsPage('Installed plugins')
    await expect
      .poll(() => installed('beacon').textContent())
      .toContain('Not running: extensions are off.')
    await shot('extensions-disabled')
    // And it stays so.
    await launch()
    await expect.poll(asked, { timeout: 15_000 }).toEqual({ extensions: [], midnight: true })
    await expect.poll(background).toBe(MIDNIGHT)
    expect(await beacon().count()).toBe(0)
    expect(starts()).toBe(3)

    await openSettingsPage('Plugin options')
    await settings().getByRole('checkbox', { name: 'Disable all extensions' }).click()
    await beacon().waitFor({ timeout: 15_000 })
    await expect.poll(starts).toBe(4)
  }, 60_000)
})
