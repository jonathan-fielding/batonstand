import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, which never updates itself: Check for Updates… says why, and
 * Settings → Updates holds the update settings. Downloading and checking an update is
 * unit-tested against a fake GitHub (src/main/updater.test.ts); installing one needs a build
 * signed with a Developer ID.
 */

let app: RunningApp
let page: Page

beforeAll(async () => {
  app = await launchApp()
  page = app.page
  await backendPid(page)
}, 30_000)

afterAll(async () => {
  await app?.close()
})

describe('updates, end to end in the packaged app', () => {
  it('Check for Updates… says a test build doesn’t update itself', async () => {
    await app.clickMenuItem('check-for-updates')
    const banner = page.getByTestId('update-banner')
    await banner.getByText('Test builds don’t update themselves.').waitFor()
  })

  it('has the update settings in Settings → Updates', async () => {
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByText('Updates', { exact: true })
      .click()
    await page.getByText('Test builds don’t update themselves.').first().waitFor()
    const checks = page.getByRole('checkbox', { name: 'Check for updates automatically' })
    expect(await checks.isChecked()).toBe(true)
    await checks.click()
    await expect.poll(() => checks.isChecked()).toBe(false)
    const downloads = page.getByRole('checkbox', { name: 'Download updates automatically' })
    expect(await downloads.isChecked()).toBe(true)
    const channel = page.getByRole('combobox', { name: 'Update channel' })
    await channel.selectOption('beta')
    await expect.poll(() => channel.inputValue()).toBe('beta')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? app.userData, 'update-settings.png'),
    })
  })
})
