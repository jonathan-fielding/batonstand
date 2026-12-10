import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeGitHub } from '@batonstand/backend/fake-github'
import {
  APP_TOKEN,
  createFakeGitHub as createFakeProjects,
} from '@batonstand/github-projects/fake-github'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: the GitHub Projects extension, loaded from a folder, with the app
 * signed in through its GitHub App. GitHub won't let a GitHub App see personal projects, so the
 * extension explains that and asks for a token; without one, it uses the app's sign-in, which
 * the app lends it without the extension seeing the token.
 */
let app: RunningApp
let page: Page
let server: Server
let github: ReturnType<typeof createFakeGitHub>
const projects = createFakeProjects()
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-github-projects-')))
const plugin = join(fixtures, 'github-projects')
const SOURCE = join(import.meta.dirname, '../../../plugins/github-projects')
const NAME = '@batonstand/github-projects'
/** The extension's GraphQL operations, answered by its own stand-in for GitHub. */
const OPERATIONS = new Set([
  'Me',
  'Projects',
  'ProjectAt',
  'Project',
  'Items',
  'Item',
  'SetOption',
  'ClearOption',
  'Issue',
  'Draft',
  'Comment',
  'Search',
])
/** The tokens the extension's requests were signed with, as GitHub got them. */
const signedWith: (string | undefined)[] = []

beforeAll(async () => {
  execFileSync('pnpm', ['run', 'build'], { cwd: SOURCE, stdio: 'pipe' })
  for (const path of ['package.json', 'README.md', 'LICENSE', 'dist/host.js']) {
    cpSync(join(SOURCE, path), join(plugin, path))
  }
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', async () => {
      const url = new URL(request.url ?? '/', github.base)
      const operation =
        url.pathname === '/graphql'
          ? /^\s*(?:query|mutation)\s+(\w+)/.exec(
              (JSON.parse(body || '{}') as { query?: string }).query ?? '',
            )?.[1]
          : undefined
      if (url.pathname === '/graphql' && operation && OPERATIONS.has(operation)) {
        signedWith.push(request.headers.authorization)
        // Signed in as the app is: its stand-in knows that token as the app's.
        const answer = await projects.handle(
          new Request('https://api.github.com/graphql', {
            method: 'POST',
            headers: { authorization: `bearer ${APP_TOKEN}` },
            body,
          }),
        )
        response.writeHead(answer.status, { 'content-type': 'application/json' })
        response.end(await answer.text())
        return
      }
      const result = github.handle(
        request.method ?? 'GET',
        url,
        new URLSearchParams(body),
        request.headers.authorization ?? null,
        body,
      )
      response.writeHead(result.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(result.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  github = createFakeGitHub(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  app = await launchApp({ env: { BATON_TEST_GITHUB_URL: github.base } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}, 120_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  server?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined
const settingsPage = async (name: string) => {
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name, exact: true })
    .click()
}
const needsToken = () => page.getByRole('dialog', { name: 'GitHub Projects needs a token' })
const board = () => page.getByTestId('extension-board')

describe('the GitHub Projects extension in the packaged app', () => {
  it('installs from its folder, saying it uses the app’s GitHub sign-in', async () => {
    await settingsPage('GitHub')
    await page.getByRole('button', { name: 'Sign in with GitHub' }).click()
    const code = page.getByTestId('github-user-code')
    await code.waitFor({ timeout: 10_000 })
    github.approve((await code.textContent()) ?? '', 'sam')
    await expect
      .poll(() => page.getByTestId('github-account').textContent(), { timeout: 10_000 })
      .toBe('Signed in as @sam.')

    await settingsPage('Find plugins')
    const settings = page.getByRole('region', { name: 'Find plugins' })
    await app.setPickedFolder(plugin)
    await settings.getByRole('button', { name: 'Load from folder…' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor({ timeout: 15_000 })
    const asked = await dialog.getByRole('list', { name: 'Permissions' }).textContent()
    expect(asked).toContain(
      'Use your GitHub sign-in to read and change whatever it can reach on GitHub, without seeing the sign-in',
    )
    expect(asked).toContain('Connect to https://api.github.com')
    await shot('github-projects-install')
    await dialog.getByRole('button', { name: 'Install' }).click()
    await app.clickMenuItem('update-plugins')
    await page
      .getByRole('region', { name: 'Installed plugins' })
      .locator(`[data-plugin="${NAME}"]`)
      .getByRole('button', { name: 'Reload' })
      .waitFor()
  }, 60_000)

  it('explains why GitHub needs a token, and asks for one', async () => {
    await page.getByRole('button', { name: 'GitHub Projects', exact: true }).click()
    const asking = needsToken()
    await asking.waitFor({ timeout: 15_000 })
    const said = (await asking.textContent()) ?? ''
    expect(said).toContain('That’s GitHub’s limit, not Batonstand’s')
    expect(said).toContain(
      'https://github.com/settings/tokens/new?scopes=project,repo,read:org&description=Batonstand%20GitHub%20Projects',
    )
    expect(said).toContain('Or leave it empty')
    // The address is a link, which opens in the browser.
    const link = asking.getByRole('link', { name: /^https:\/\/github\.com\/settings\/tokens\/new/ })
    await link.click()
    await expect
      .poll(() => app.opened())
      .toContain(
        'https://github.com/settings/tokens/new?scopes=project,repo,read:org&description=Batonstand%20GitHub%20Projects',
      )
    const token = asking.getByLabel('Personal access token (optional)')
    expect(await token.getAttribute('type')).toBe('password')
    await shot('github-projects-token')

    // Left empty, the app's GitHub App is tried, and GitHub won't let it see the projects.
    projects.settings.appReachesProjects = false
    await asking.getByRole('button', { name: 'Connect' }).click()
    await expect
      .poll(async () => (await needsToken().textContent()) ?? '', { timeout: 15_000 })
      .toContain('Resource not accessible by integration')
    expect(await needsToken().textContent()).toContain('GitHub’s limit, not Batonstand’s')
    await shot('github-projects-token-refused')
    await needsToken().getByRole('button', { name: 'Cancel' }).click()
    await expect
      .poll(async () => (await board().textContent()) ?? '', { timeout: 15_000 })
      .toContain('No GitHub project yet')
  }, 60_000)

  it('uses the app’s sign-in for what it can see, never being given the token', async () => {
    projects.settings.appReachesProjects = true
    await page.getByRole('button', { name: /^Search\s*⌘K$/ }).click()
    await page.keyboard.type('GitHub Projects: Connect')
    await page.keyboard.press('Enter')
    await needsToken().waitFor({ timeout: 15_000 })
    await needsToken().getByRole('button', { name: 'Connect' }).click()
    const chooser = page.getByRole('dialog', { name: 'Add a GitHub project' })
    await chooser.waitFor({ timeout: 15_000 })
    await chooser.getByRole('combobox', { name: 'Project' }).selectOption('PVT_roadmap')
    await shot('github-projects-choose')
    await chooser.getByRole('button', { name: 'Show project' }).click()
    await expect
      .poll(async () => (await board().textContent()) ?? '', { timeout: 15_000 })
      .toContain('Fix the sign-in form')
    await shot('github-projects-board')
    // The app signed each request with its own token, which the extension never had.
    expect(signedWith.length).toBeGreaterThan(0)
    expect(new Set(signedWith).size).toBe(1)
    expect(signedWith[0]).toMatch(/^Bearer /)
  }, 60_000)
})
