import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-setup-')))

beforeAll(async () => {
  const repo = join(fixtures, 'api')
  mkdirSync(repo)
  execFileSync('git', ['-C', repo, 'init', '--quiet', '--initial-branch', 'main'])
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  ])
  app = await launchApp()
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.waitForSelector('[data-repo="api"]')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

async function saveSetupScript(script: string) {
  await page.locator('[data-repo="api"] > div > button:not([aria-expanded])').first().click()
  await page.getByLabel('Setup script').fill(script)
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText('Saved').waitFor()
}

async function newWorkspace() {
  await page.locator('[data-repo="api"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in api' }).click()
  await page.getByRole('region', { name: /^Workspace / }).waitFor()
  return (
    (await page
      .getByRole('region', { name: /^Workspace / })
      .locator('h1')
      .textContent()) ?? ''
  )
}

const status = () => page.getByTestId('workspace-status').textContent()
const setupLog = () => page.getByRole('log', { name: 'Setup log' }).textContent()
const card = () => page.getByRole('region', { name: 'Initialization', exact: true })
const tabs = () =>
  page.getByRole('tablist', { name: 'Workspace' }).getByRole('tab').allTextContents()

describe('setup script, end to end in the packaged app', () => {
  it('a failing script leaves the workspace failed, with its log viewable', async () => {
    await saveSetupScript(
      'echo "setting up $BATONSTAND_WORKSPACE_NAME"\necho "missing tool" >&2\nexit 4',
    )
    const name = await newWorkspace()
    await expect
      .poll(status, { timeout: 20_000 })
      .toBe('Failed: The setup script failed (exit code 4).')
    expect(await page.locator(`[data-workspace="${name}"]`).getAttribute('data-state')).toBe(
      'failed',
    )
    await expect.poll(setupLog).toContain(`setting up ${name}`)
    expect(await setupLog()).toContain('missing tool')

    // Fixed, it can be retried from the workspace.
    await saveSetupScript('echo "all good in $(basename "$PWD")"')
    await page.locator(`[data-workspace="${name}"] button[data-row]`).click()
    await card().getByRole('button', { name: 'Retry setup' }).click()
    await expect.poll(status, { timeout: 20_000 }).toBe('Ready')
    // Ready, the card goes; the log is in the Logs menu.
    await expect.poll(() => card().count()).toBe(0)
    await page.getByRole('button', { name: 'Logs' }).click()
    await page.getByRole('menuitem', { name: 'Setup log' }).click()
    await expect.poll(setupLog).toContain(`all good in ${name}`)
  })

  it('a running script can be cancelled', async () => {
    await saveSetupScript('echo waiting\nsleep 30')
    await newWorkspace()
    await expect.poll(status, { timeout: 20_000 }).toBe('Running the setup script…')
    // It opens on its chat, which waits, with the logs in a card rather than tabs.
    expect(await tabs()).not.toContain('Setup log')
    expect(await tabs()).not.toContain('Initialization log')
    expect(await page.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe(
      'The workspace isn’t ready yet',
    )
    const toggle = card().getByRole('button', { name: /^Initializing/ })
    expect(await toggle.getAttribute('aria-expanded')).toBe('false')
    await toggle.click()
    await expect.poll(setupLog).toContain('waiting')
    await card().getByRole('button', { name: 'Cancel setup' }).click()
    await expect.poll(status).toBe('Failed: Setup was cancelled.')
  })
})
