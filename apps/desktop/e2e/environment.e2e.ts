import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: variables set in Settings → Environment and on a repository
 * reach the setup script, with the repository's own winning.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-env-')))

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

async function addVariable(name: string, value: string) {
  await page.getByLabel('Variable name').fill(name)
  await page.getByLabel('Variable value').fill(value)
  await page.getByRole('button', { name: /^(Add|Replace)$/ }).click()
  await page.getByRole('listitem').filter({ hasText: name }).first().waitFor()
}

describe('environment variables, end to end in the packaged app', () => {
  it('keeps a variable hidden until shown, and can change and remove it', async () => {
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Environment' })
      .click()
    await page.getByText('No variables set').waitFor()

    await page.getByLabel('Variable name').fill('1BAD')
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('don’t start')
    expect(await page.getByRole('button', { name: 'Add', exact: true }).isDisabled()).toBe(true)

    await addVariable('SHARED_VAR', 'from settings')
    await addVariable('OVERRIDDEN', 'user value')
    const row = page.getByRole('listitem').filter({ hasText: 'SHARED_VAR' })
    expect(await row.textContent()).not.toContain('from settings')
    await page.getByRole('button', { name: 'Show SHARED_VAR' }).click()
    expect(await row.textContent()).toContain('from settings')
    await page.getByRole('button', { name: 'Edit SHARED_VAR' }).click()
    await page.getByLabel('Value of SHARED_VAR').fill('changed')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => row.textContent()).toContain('changed')

    await addVariable('TEMPORARY', 'x')
    await page.getByRole('button', { name: 'Remove TEMPORARY' }).click()
    await expect
      .poll(() => page.getByRole('listitem').filter({ hasText: 'TEMPORARY' }).count())
      .toBe(0)
  })

  it('reach a workspace’s setup script, the repository’s own winning', async () => {
    await page.locator('[data-repo="api"] > div > button:not([aria-expanded])').first().click()
    await page.getByLabel('Setup script').fill('echo "env=$SHARED_VAR/$OVERRIDDEN"')
    const environment = page.getByRole('region', { name: 'Environment variables' })
    await environment.getByLabel('Variable name').fill('OVERRIDDEN')
    await environment.getByLabel('Variable value').fill('repo value')
    await environment.getByRole('button', { name: 'Add', exact: true }).click()
    await environment.getByRole('listitem').filter({ hasText: 'OVERRIDDEN' }).waitFor()
    // Passed on from Settings, not repeated here.
    await environment.getByText('SHARED_VAR').waitFor()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('Saved').waitFor()

    await page.locator('[data-repo="api"] > div').hover()
    await page.getByRole('button', { name: 'New workspace in api' }).click()
    await page.getByRole('region', { name: /^Workspace / }).waitFor()
    // Ready, the setup card goes; the log is in the Logs menu.
    await expect
      .poll(() => page.getByTestId('workspace-status').textContent(), { timeout: 20_000 })
      .toBe('Ready')
    await page.getByRole('button', { name: 'Logs' }).click()
    await page.getByRole('menuitem', { name: 'Setup log' }).click()
    await expect
      .poll(() => page.getByRole('log', { name: 'Setup log' }).textContent())
      .toContain('env=changed/repo value')
  })
})
