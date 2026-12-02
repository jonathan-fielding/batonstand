import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: Settings' search, its Advanced page (the Claude Code path and
 * terminal scrollback) and its Repositories page.
 */
let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-advanced-')))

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
  await app.clickMenuItem('open-settings')
  await page.getByRole('navigation', { name: 'Settings' }).waitFor()
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const nav = () => page.getByRole('navigation', { name: 'Settings' })

describe('searching Settings', () => {
  it('narrows the pages by what they cover, and says when nothing matches', async () => {
    const search = page.getByRole('searchbox', { name: 'Search settings' })
    await search.fill('scrollback')
    const matches = page.getByRole('list', { name: 'Matching settings' })
    await matches.waitFor()
    expect(await matches.getByRole('button').allTextContents()).toEqual(['Advanced'])

    await search.fill('zzzz nothing')
    await matches.getByText('Nothing matches.').waitFor()

    await search.press('Escape')
    await nav().getByRole('button', { name: 'Environment' }).waitFor()
    expect(await matches.count()).toBe(0)
  })

  it('opens the first match with Enter', async () => {
    const search = page.getByRole('searchbox', { name: 'Search settings' })
    await search.fill('claude executable')
    await search.press('Enter')
    await page.getByRole('heading', { name: 'Advanced', exact: true }).waitFor()
    await search.fill('')
  })

  it('moves the focus to the search box when ⌘F is pressed', async () => {
    await page.getByRole('heading', { name: 'Advanced', exact: true }).click()
    await page.evaluate(() =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true })),
    )
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
      .toBe('Search settings')
  })
})

describe('Advanced', () => {
  it('keeps the terminal scrollback, and refuses numbers out of range', async () => {
    await nav().getByRole('button', { name: 'Advanced' }).click()
    const lines = page.getByLabel('Terminal scrollback lines')
    expect(await lines.inputValue()).toBe('5000')

    await lines.fill('10')
    await page.getByRole('alert').filter({ hasText: 'whole number' }).waitFor()
    expect(await page.getByRole('button', { name: 'Save terminal scrollback' }).isDisabled()).toBe(
      true,
    )

    await lines.fill('2000')
    await page.getByRole('button', { name: 'Save terminal scrollback' }).click()
    await nav().getByRole('button', { name: 'Git', exact: true }).click()
    await nav().getByRole('button', { name: 'Advanced' }).click()
    await expect.poll(() => page.getByLabel('Terminal scrollback lines').inputValue()).toBe('2000')
  })

  it('keeps the Claude Code path, and asks for a full one', async () => {
    const path = page.getByLabel('Claude Code executable', { exact: true })
    await path.fill('claude')
    await page.getByRole('alert').filter({ hasText: 'full path' }).waitFor()
    expect(
      await page.getByRole('button', { name: 'Save claude code executable' }).isDisabled(),
    ).toBe(true)

    await path.fill('/opt/somewhere/claude')
    await page.getByRole('button', { name: 'Save claude code executable' }).click()
    await nav().getByRole('button', { name: 'Git', exact: true }).click()
    await nav().getByRole('button', { name: 'Advanced' }).click()
    await expect
      .poll(() => page.getByLabel('Claude Code executable', { exact: true }).inputValue())
      .toBe('/opt/somewhere/claude')
  })
})

describe('Repositories', () => {
  it('lists each repository and opens its own settings', async () => {
    await nav().getByRole('button', { name: 'Repositories' }).click()
    const list = page.getByRole('list', { name: 'Repositories' })
    await list.getByText('api', { exact: true }).waitFor()
    await list.getByRole('button', { name: /api/ }).click()
    await page.getByLabel('Repository api').waitFor()
  })
})
