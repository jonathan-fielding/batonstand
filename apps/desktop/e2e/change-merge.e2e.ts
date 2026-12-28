import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeGitHub } from '@batonstand/backend/fake-github'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

let app: RunningApp
let page: Page
let server: Server
let github: ReturnType<typeof createFakeGitHub>
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-change-merge-')))

/** A repository whose origin is on GitHub, so the installation check covers it. */
function githubClone(name: string, remote: string): string {
  const path = join(fixtures, name)
  mkdirSync(path)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', path, ...args], {
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    })
  git('init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(path, 'README.md'), '# fixture\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  git('remote', 'add', 'origin', remote)
  return path
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
    })
    request.on('end', () => {
      const url = new URL(request.url ?? '/', github.base)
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
  app = await launchApp({
    env: {
      BATON_TEST_GITHUB_URL: github.base,
      BATON_TEST_AGENT_RECORDING: join(
        import.meta.dirname,
        '../../../packages/agent-claude/src/fixtures/claude-session.json',
      ),
    },
  })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  for (const name of ['widgets', 'gadgets']) {
    await app.setPickedFolder(githubClone(name, `https://github.com/acme/${name}.git`))
    await app.clickMenuItem('add-repository')
    await page.waitForSelector(`[data-repo="${name}"]`)
  }
}, 60_000)

afterAll(async () => {
  await app?.close()
  server?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('merging the pull requests of a change, in the packaged app', () => {
  it('warns about an out-of-order merge, then merges in order and finishes the change', async () => {
    await app.clickMenuItem('open-settings')
    await page
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'GitHub', exact: true })
      .click()
    await page.getByRole('button', { name: 'Sign in with GitHub' }).click()
    const code = page.getByTestId('github-user-code')
    await expect.poll(() => code.count()).toBe(1)
    github.approve((await code.textContent()) ?? '', 'mona')
    await expect
      .poll(() => page.getByTestId('github-account').textContent(), { timeout: 10_000 })
      .toBe('Signed in as @mona.')
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    const dialog = page.getByRole('dialog', { name: 'New change' })
    await dialog.getByRole('textbox').fill('Add billing')
    await dialog.getByRole('checkbox', { name: 'widgets' }).check()
    await dialog.getByRole('checkbox', { name: 'gadgets' }).check()
    await dialog.getByRole('button', { name: 'Create 2 workspaces' }).click()
    await dialog.waitFor({ state: 'detached' })
    const changePage = page.locator('[data-change-page]')
    await changePage.waitFor()
    await expect.poll(() => changePage.locator('li[data-workspace]').count()).toBe(2)

    // One pull request in each, linked by URL; the workspaces have no commits of their own,
    // so each head is the repository's first commit.
    const list = () =>
      page.evaluate(async () => {
        const listed = await window.api.invoke('workspaces.list', {})
        return listed.ok
          ? listed.value.workspaces.map((w) => ({
              id: w.id,
              path: w.directoryPath,
              state: w.state,
            }))
          : []
      })
    await expect
      .poll(async () => (await list()).filter((w) => w.state === 'ready').length, {
        timeout: 30_000,
      })
      .toBe(2)
    const linked = await list()
    const sha = (path: string) =>
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path, encoding: 'utf8' }).trim()
    github.state.pulls = linked.map(({ path }) => {
      const repo = path.includes('widgets') ? 'widgets' : 'gadgets'
      return {
        repo: `acme/${repo}`,
        number: repo === 'widgets' ? 1 : 2,
        title: `${repo} part`,
        head: 'change/branch',
        checks: 'SUCCESS' as const,
        mergeable: 'MERGEABLE' as const,
        headSha: sha(path),
      }
    })
    for (const { id, path } of linked) {
      const repo = path.includes('widgets') ? 'widgets' : 'gadgets'
      const number = repo === 'widgets' ? 1 : 2
      const result = await page.evaluate(
        ([workspaceId, url]) =>
          window.api.invoke('pullRequests.link', {
            workspaceId: workspaceId as string,
            url: url as string,
          }),
        [id, `https://github.com/acme/${repo}/pull/${number}`],
      )
      expect(JSON.stringify(result)).toContain('"ok":true')
      await expect
        .poll(() => changePage.locator(`li[data-merge-row="${repo}"]`).textContent())
        .toContain('Ready to merge')
    }
    const merging = changePage.getByRole('region', { name: 'Merging' })
    await merging.waitFor({ timeout: 30_000 })
    await expect
      .poll(() => merging.textContent(), { timeout: 30_000 })
      .toMatch(/widgetsReady to merge.*gadgetsReady to merge/s)

    // Gadgets is released after widgets; merging it first warns and explains.
    const gadgets = merging.locator('li[data-merge-row="gadgets"]')
    const after = changePage.getByLabel('Release gadgets after')
    await after.selectOption({ label: 'widgets' })
    // The select shows what is saved, so this waits for the order to be kept; widgets is first
    // in the list either way, and merging before it was saved would not warn.
    await expect
      .poll(() => after.evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent))
      .toBe('widgets')
    await gadgets.getByRole('button', { name: 'Merge', exact: true }).click()
    const warn = page.getByRole('dialog', { name: 'Merge gadgets now?' })
    await warn.waitFor()
    expect(await warn.textContent()).toContain('widgets')
    await warn.getByRole('button', { name: 'Cancel' }).click()
    await warn.waitFor({ state: 'detached' })
    expect(github.state.merges).toEqual([])

    // Confirmed, it goes ahead.
    await gadgets.getByRole('button', { name: 'Merge', exact: true }).click()
    await warn.waitFor()
    await warn.getByRole('button', { name: 'Merge anyway' }).click()
    await expect.poll(() => github.state.merges.length, { timeout: 30_000 }).toBe(1)
    await expect.poll(() => gadgets.textContent(), { timeout: 30_000 }).toContain('Merged')

    // The rest in order: Merge next takes widgets, with no warning, and the change is done.
    await merging.getByRole('button', { name: 'Merge next: widgets' }).click()
    await expect.poll(() => github.state.merges.length, { timeout: 30_000 }).toBe(2)
    await expect
      .poll(() => merging.getByText('Every pull request is merged.').count(), { timeout: 30_000 })
      .toBe(1)
  }, 120_000)
})
