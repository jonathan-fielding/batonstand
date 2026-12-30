import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/** In the packaged debug build: the first-run introduction. */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-intro-')))
const userData = join(fixtures, 'user-data')
const intro = () => page.getByRole('dialog', { name: 'Welcome to Batonstand' })
const next = () => intro().getByRole('button', { name: 'Next' }).click()
const setting = (key: string, value: unknown) =>
  page.evaluate(
    ([k, v]) => window.api.invoke('settings.set', { key: k as string, value: v as never }),
    [key, value],
  )

beforeAll(async () => {
  mkdirSync(userData)
  app = await launchApp({ userData, env: { BATON_TEST_SHOW_INTRO: '1' } })
  page = app.page
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('the introduction', () => {
  it('opens on a fresh install and says what a workspace is', async () => {
    await intro().waitFor()
    expect(await intro().textContent()).toContain('git worktree')
    expect(await intro().textContent()).toContain('CSV export button')
  })

  it('teaches what a change is', async () => {
    await next()
    expect(await intro().textContent()).toContain('Each repository gets its own pull request')
    expect(await intro().textContent()).toContain('New → Change…')
    expect(await intro().textContent()).toContain('Export invoices as CSV')
    expect(await intro().textContent()).toContain('1/2 ready')
  })

  it('says when Claude Code can’t be found, and finds it once it can', async () => {
    await setting('claude.executable', join(fixtures, 'nowhere'))
    await next()
    const claude = intro().locator('[data-requirement="Claude Code"]')
    await expect.poll(() => claude.getAttribute('data-state')).toBe('missing')
    expect(await claude.textContent()).toContain('can’t be run')
    expect(await intro().locator('[data-requirement="Git"]').getAttribute('data-state')).toBe(
      'found',
    )

    const fake = join(fixtures, 'claude')
    writeFileSync(fake, '#!/bin/sh\n')
    chmodSync(fake, 0o755)
    await setting('claude.executable', fake)
    await intro().getByRole('button', { name: 'Check again' }).click()
    await expect.poll(() => claude.getAttribute('data-state')).toBe('found')
  })

  it('offers the themes and the official plugins', async () => {
    await next()
    await intro().getByRole('radio').last().click({ force: true })
    await expect.poll(() => page.locator('html').getAttribute('data-appearance')).toBe('dark')
    await next()
    expect(await intro().textContent()).toContain('Notify me when an agent needs me')
    await next()
    expect(await intro().textContent()).toContain('GitHub Projects')
    expect(await intro().textContent()).toContain('Jira')
  })

  it('ends with a repository and a first workspace, and never opens again', async () => {
    await next()
    const repo = join(fixtures, 'first')
    mkdirSync(repo)
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=t@example.invalid',
        ...args,
      ])
    git('init', '--quiet', '--initial-branch', 'main')
    writeFileSync(join(repo, 'README.md'), 'one\n')
    git('add', '-A')
    git('commit', '--quiet', '-m', 'x')
    await app.setPickedFolder(repo)
    await intro().getByRole('button', { name: 'Choose a folder…' }).click()
    await intro().getByRole('button', { name: 'Create workspace' }).click()
    await page.locator('li[data-workspace]').first().waitFor({ timeout: 20_000 })
    expect(await intro().count()).toBe(0)

    // The tour starts on the new workspace, and can be skipped.
    const tour = page.getByRole('region', { name: 'Tour' })
    await tour.waitFor()
    expect(await tour.textContent()).toContain('Your repositories and workspaces')
    await tour.getByRole('button', { name: 'Skip tour' }).click()
    await expect.poll(() => tour.count()).toBe(0)

    await app.close()
    app = await launchApp({ userData, env: { BATON_TEST_SHOW_INTRO: '1' } })
    page = app.page
    await page.waitForSelector('nav[aria-label="Repositories"]')
    expect(await intro().count()).toBe(0)
  })

  it('Help → Welcome to Batonstand… brings it back', async () => {
    await app.clickMenuItem('show-introduction')
    await intro().waitFor()
    await intro().getByRole('button', { name: 'Skip' }).click()
    await expect.poll(() => intro().count()).toBe(0)
  })
})
