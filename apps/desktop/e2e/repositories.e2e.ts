import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-repos-')))
// Kept across the restart below; launchApp only deletes data folders it made itself.
const userData = join(fixtures, 'user-data')
/** For the app's own commits: CI machines have no git identity. */
const gitIdentity = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
}

function gitRepo(name: string): string {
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
  git('init', '--quiet', '--initial-branch', 'trunk')
  writeFileSync(join(path, 'README.md'), '# fixture\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  return path
}

beforeAll(async () => {
  mkdirSync(userData)
  app = await launchApp({ userData, env: gitIdentity })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const repoNames = () =>
  page.locator('[data-repo]').evaluateAll((items) => items.map((item) => item.dataset.repo))

describe('adding a repository, end to end in the packaged app', () => {
  it('starts with none', async () => {
    // The list shows once the backend has started, which can take a few seconds on CI.
    await expect
      .poll(() => page.getByText('No repositories yet.').count(), { timeout: 15_000 })
      .toBe(1)
  })

  it('File → Add Repository… adds the picked git repository to the sidebar', async () => {
    await app.setPickedFolder(gitRepo('my-app'))
    await app.clickMenuItem('add-repository')
    await expect.poll(repoNames).toEqual(['my-app'])
    const row = page.locator('[data-repo="my-app"] > div')
    expect(await row.getAttribute('title')).toBe(join(fixtures, 'my-app'))
    expect(await row.textContent()).toContain('trunk') // the default branch
  })

  it('the sidebar button adds another, and both survive a restart', async () => {
    await app.setPickedFolder(gitRepo('service'))
    await app.clickMenuItem('add-repository')
    await expect.poll(repoNames).toEqual(['my-app', 'service'])

    await app.close()
    app = await launchApp({ userData, env: gitIdentity })
    page = app.page
    await expect.poll(repoNames, { timeout: 10_000 }).toEqual(['my-app', 'service'])
  })

  it('a folder that isn’t a git repository offers to make it one', async () => {
    const plain = join(fixtures, 'notes')
    mkdirSync(plain)
    writeFileSync(join(plain, 'todo.md'), '- write tests\n')
    await app.setPickedFolder(plain)
    await app.clickMenuItem('add-repository')
    const dialog = page.getByRole('dialog', { name: 'Not a git repository' })
    await expect.poll(() => dialog.textContent()).toContain('“notes” isn’t a git repository')

    // Cancel leaves the folder alone.
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => dialog.count()).toBe(0)
    expect(existsSync(join(plain, '.git'))).toBe(false)
    expect(await repoNames()).toEqual(['my-app', 'service'])

    // Asked again, Create repository makes it one, with its files committed, and adds it.
    await app.clickMenuItem('add-repository')
    await dialog.getByRole('button', { name: 'Create repository' }).click()
    await expect.poll(repoNames).toEqual(['my-app', 'service', 'notes'])
    expect(await dialog.count()).toBe(0)
    const files = execFileSync('git', ['-C', plain, 'ls-files'], { encoding: 'utf8' })
    expect(files.trim()).toBe('todo.md')
  })

  it('adding the same repository twice says it is already added', async () => {
    await app.setPickedFolder(join(fixtures, 'my-app'))
    await app.clickMenuItem('add-repository')
    await expect
      .poll(() => page.getByRole('alert').textContent())
      .toContain('“my-app” is already added.')
  })

  it('says on its card what a repository is and where its website is, from its package.json when it isn’t on GitHub', async () => {
    writeFileSync(
      join(fixtures, 'service', 'package.json'),
      JSON.stringify({
        name: 'service',
        description: 'The billing service.',
        homepage: 'https://billing.example.com/',
      }),
    )
    await page.getByRole('button', { name: 'Repositories', exact: true }).click()
    const card = (name: string) => page.locator(`li[data-repo-row="${name}"]`)
    await card('service').waitFor()
    await expect
      .poll(() => card('service').getByTestId('repo-description').textContent())
      .toBe('The billing service.')
    const link = card('service').getByTestId('repo-homepage')
    expect(await link.getAttribute('href')).toBe('https://billing.example.com/')
    expect(await link.textContent()).toBe('billing.example.com')
    // One with nothing to say has no line for it.
    expect(await card('my-app').getByTestId('repo-description').count()).toBe(0)
    expect(await card('my-app').getByTestId('repo-homepage').count()).toBe(0)
  })
})
