import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeRegistry, themePackage } from '@batonstand/backend/fake-npm'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, against a stand-in npm registry on this Mac:
 * installing a package with no provenance shows the warning, and a tampered tarball is
 * rejected. Also searching, updating and removing.
 */
let app: RunningApp
let page: Page
let npm: Awaited<ReturnType<typeof createFakeRegistry>>
const violations: string[] = []

beforeAll(async () => {
  npm = await createFakeRegistry()
  const midnight = themePackage('midnight', '1.0.0', { label: 'Midnight', bg: '#102030' })
  const picture = readFileSync(
    join(import.meta.dirname, '../../../themes/dracula/docs/images/default.png'),
  )
  npm.publish({
    ...midnight,
    files: { ...midnight.files, 'docs/images/default.png': picture },
  })
  npm.publish({ ...themePackage('trojan', '1.0.0', { label: 'Trojan' }), tamper: true })
  app = await launchApp()
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.clickMenuItem('open-settings')
  await openSettingsPage('Plugin options')
}, 40_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  expect(violations).toEqual([])
  await app?.close()
  await npm?.close()
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined

const settings = () =>
  page.getByRole('region', { name: /^(Find plugins|Installed plugins|Plugin options)$/ })
const dialog = () => page.getByRole('dialog')
const installed = (name: string) =>
  page.getByRole('region', { name: 'Installed' }).locator(`[data-plugin="${name}"]`)
const shown = (name: string) =>
  page.getByRole('list', { name: 'Gallery' }).locator(`[data-plugin="${name}"]`)
const found = (name: string) =>
  page.getByRole('list', { name: 'Search results' }).locator(`[data-plugin="${name}"]`)
const lockfile = () =>
  JSON.parse(readFileSync(join(app.userData, 'plugins/plugins.lock.json'), 'utf8'))
const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
const openSettingsPage = async (name: string) => {
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name, exact: true })
    .click()
}

describe('plugins from npm, end to end in the packaged app', () => {
  it('asks the registry nothing until the user does', async () => {
    const address = settings().getByRole('textbox', { name: 'Registry address' })
    await address.fill(npm.url)
    await settings().getByRole('button', { name: 'Save' }).click()
    await expect
      .poll(() => settings().getByRole('button', { name: 'Save' }).isDisabled())
      .toBe(true)
    expect(npm.requests).toEqual([])

    await app.clickMenuItem('find-plugins')
    await shown('midnight').locator('img').waitFor()
    expect(await shown('midnight').textContent()).toContain('1.0.0')
    expect(await shown('midnight').textContent()).toContain('Midnight, a theme')
    await shot('plugins-gallery')
    await settings().getByRole('button', { name: 'Search' }).click()
    await found('midnight').waitFor()
    expect(await found('midnight').textContent()).toContain('1,234 downloads a week')
    expect(await found('midnight').textContent()).toContain('No provenance')
    await shot('plugins-search')
  })

  it('warns about a package with no provenance before installing it', async () => {
    await found('midnight').getByRole('button', { name: 'Install' }).click()
    await dialog().waitFor()
    expect(await dialog().getByRole('note').textContent()).toContain('No provenance')
    expect(await dialog().textContent()).toContain('Published by someone')
    expect(await dialog().textContent()).toContain('Theme: Midnight')
    // With a warning, Cancel is what ↵ would press.
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Cancel')
    await shot('plugins-no-provenance')
    expect(existsSync(join(app.userData, 'plugins/midnight'))).toBe(false)
    await dialog().getByRole('button', { name: 'Install' }).click()
    await expect.poll(() => dialog().count()).toBe(0)
    const action = found('midnight').getByRole('button', { name: 'Installed' })
    await expect.poll(() => action.isDisabled()).toBe(true)
    await openSettingsPage('Installed plugins')
    await installed('midnight').waitFor()
    expect(await installed('midnight').textContent()).toContain('No provenance')
    expect(lockfile().plugins).toMatchObject([
      { name: 'midnight', version: '1.0.0', provenance: null, enabled: true },
    ])
  })

  it('rejects a tampered download', async () => {
    await openSettingsPage('Find plugins')
    await settings().getByRole('button', { name: 'Search' }).click()
    await found('trojan').getByRole('button', { name: 'Install' }).click()
    await expect.poll(() => settings().getByRole('alert').textContent()).toContain('tampered with')
    expect(await dialog().count()).toBe(0)
    expect(existsSync(join(app.userData, 'plugins/trojan'))).toBe(false)
    expect(lockfile().plugins).toHaveLength(1)
    await shot('plugins-tampered')
  })

  it('checks provenance, and rejects one that’s about another package', async () => {
    // A real signed attestation (semver’s): the signature holds, the subject doesn’t.
    const attestations = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          '../../../packages/backend/src/plugins/fixtures/semver-7.8.6.attestations.json',
        ),
        'utf8',
      ),
    )
    npm.publish({ ...themePackage('borrowed', '1.0.0'), attestations })
    const name = settings().getByRole('textbox', { name: 'Package name' })
    await name.fill('borrowed')
    await name.press('Enter')
    await expect
      .poll(() => settings().getByRole('alert').textContent())
      .toContain('it’s about a different package')
    expect(lockfile().plugins).toHaveLength(1)
  })

  it('offers the installed theme, and recolours the app as an update changes it', async () => {
    await openSettingsPage('Appearance')
    const appearance = page.getByRole('region', { name: 'Appearance' })
    await appearance.locator('label', { hasText: 'Midnight' }).click()
    await expect.poll(background).toBe('rgb(16, 32, 48)')

    npm.publish(themePackage('midnight', '1.1.0', { label: 'Midnight', bg: '#203040' }))
    await openSettingsPage('Installed plugins')
    await settings().getByRole('button', { name: 'Check for updates' }).click()
    await page.getByText('Updated midnight to 1.1.0.').waitFor()
    await expect.poll(() => installed('midnight').textContent()).toContain('1.1.0')
    await expect.poll(background).toBe('rgb(32, 48, 64)')
  })

  it('asks before an update from another publisher', async () => {
    npm.publish({
      ...themePackage('midnight', '2.0.0', { label: 'Midnight' }),
      publisher: 'mallory',
    })
    await settings().getByRole('button', { name: 'Check for updates' }).click()
    await expect
      .poll(() => installed('midnight').textContent())
      .toContain('Published by mallory; the installed version was published by someone.')
    expect(lockfile().plugins[0].version).toBe('1.1.0')
    await shot('plugins-update-held')
    await installed('midnight').getByRole('button', { name: 'Review update' }).click()
    expect(await dialog().getByRole('list', { name: 'Warnings' }).textContent()).toContain(
      'mallory',
    )
    await dialog().getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => dialog().count()).toBe(0)
  })

  it('refuses packages without provenance when told to', async () => {
    await openSettingsPage('Plugin options')
    await settings().getByRole('checkbox', { name: 'Require provenance' }).click()
    await expect
      .poll(() => settings().getByRole('checkbox', { name: 'Require provenance' }).isChecked())
      .toBe(true)
    await openSettingsPage('Find plugins')
    const name = settings().getByRole('textbox', { name: 'Package name' })
    await name.fill('midnight@2.0.0')
    await name.press('Enter')
    await expect
      .poll(() => settings().getByRole('alert').textContent())
      .toContain('only packages with it')
  })

  it('removes a theme, and the app goes back to its own', async () => {
    await openSettingsPage('Installed plugins')
    await installed('midnight').getByRole('button', { name: 'Remove' }).click()
    await dialog().getByRole('button', { name: 'Remove' }).click()
    await expect.poll(() => installed('midnight').count()).toBe(0)
    await expect.poll(background).toBe('rgb(22, 23, 27)')
    expect(existsSync(join(app.userData, 'plugins/midnight'))).toBe(false)
  })
})
