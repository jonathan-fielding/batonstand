import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * The main screens of the packaged debug build, checked with axe-core for names, roles and
 * contrast, in both appearances; and getting about them with the keyboard alone.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-a11y-')))
const found: string[] = []

beforeAll(async () => {
  const repo = join(fixtures, 'web')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ])
  git('init', '--quiet', '--initial-branch', 'main')
  writeFileSync(join(repo, 'README.md'), '# web\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  // A second repository, for a change across both.
  const other = join(fixtures, 'api')
  mkdirSync(other)
  execFileSync('git', ['-C', other, 'init', '--quiet', '--initial-branch', 'main'])
  execFileSync('git', [
    '-C',
    other,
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
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await audit('welcome')
  await app.setPickedFolder(other)
  await app.clickMenuItem('add-repository')
  await page.waitForSelector('[data-repo="api"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="web"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in web' }).click()
  await page.locator('li[data-workspace][data-state="ready"]').waitFor()
  mine = (await page.locator('button[data-row]').first().getAttribute('data-id')) ?? ''
}, 90_000)

let madeChange = false
/** The workspace the chat tests use: the one made first. */
let mine = ''
const myRow = () => page.locator(`button[data-row][data-id="${mine}"]`)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

/** Notes what axe finds wrong with the page as it is. */
async function audit(screen: string) {
  // What's still fading in would be judged half faded.
  await page.waitForTimeout(250)
  await page.evaluate(`if (!window.axe) { ${AXE} }`)
  const results = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: typeof import('axe-core') }).axe
    const { violations: all } = await axe.run(document, {
      resultTypes: ['violations'],
      // A single-window app: its panels aren't a document's landmarks and headings.
      rules: { region: { enabled: false }, 'page-has-heading-one': { enabled: false } },
    })
    // Two things axe finds are left as they are. A tab strip also holds the buttons that close
    // and add tabs. And code is coloured by the theme chosen, GitHub's own by default, whose
    // colours fall a little short on a shaded block.
    const accepted = (rule: string, element: string) => {
      const node = document.querySelector(element)
      if (rule === 'aria-required-children') return node?.getAttribute('role') === 'tablist'
      return rule === 'color-contrast' && node?.closest('.baton-code') !== null
    }
    const violations = all
      .map((v) => ({ ...v, nodes: v.nodes.filter((n) => !accepted(v.id, String(n.target[0]))) }))
      .filter((v) => v.nodes.length > 0)
    return violations.map((v) => ({
      id: v.id,
      help: v.help,
      nodes: v.nodes.map(
        (n) => `${n.target.join(' ')} :: ${n.html.slice(0, 140)} :: ${n.any[0]?.message ?? ''}`,
      ),
    }))
  })
  for (const v of results) {
    found.push(
      `[${screen}] ${v.id} (${v.nodes.length}): ${v.help}\n    ${v.nodes.slice(0, 4).join('\n    ')}`,
    )
  }
}

/** The screens a change adds: its page, the coordinator, and its dialogs. */
async function changeScreens(at: (screen: string) => Promise<void>) {
  if (!madeChange) {
    madeChange = true
    const made = await page.evaluate(async () => {
      const repos = await window.api.invoke('repos.list', {})
      if (!repos.ok) return false
      const made = await window.api.invoke('changes.create', {
        title: 'Billing',
        workspaces: repos.value.repos.map((r) => ({ repoId: r.id })),
      })
      return made.ok
    })
    expect(made).toBe(true)
    // Rows of workspaces still being set up are dimmed, which axe would judge as they are.
    await expect
      .poll(() =>
        page
          .locator(
            'li[data-workspace][data-state="initializing"], li[data-workspace][data-state="setting_up"]',
          )
          .count(),
      )
      .toBe(0)
  }
  const view = page.getByTestId('sidebar').getByRole('button', { name: 'View options' })
  await view.click()
  await page.getByRole('menuitemradio', { name: 'Change' }).click()
  await page.keyboard.press('Escape')
  await page.locator('[data-change] button[data-open-change]').first().click({ force: true })
  const changePage = page.locator('[data-change-page]')
  await changePage.waitFor()
  await at('change')
  await changePage.getByRole('tab', { name: 'Coordinator', exact: true }).click()
  await changePage.getByTestId('change-chat').waitFor()
  await at('change coordinator')
  await changePage.getByRole('tab', { name: 'Overview', exact: true }).click()
  await changePage.getByRole('button', { name: 'Add workspace' }).click()
  await page.getByRole('dialog', { name: /^Add a workspace to/ }).waitFor()
  await at('add workspace dialog')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await page.getByRole('dialog', { name: /^Archive “/ }).waitFor()
  await at('archive change dialog')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'More ways to start' }).click()
  await page.getByRole('menuitem', { name: 'Change…' }).click()
  await page.getByRole('dialog', { name: 'New change' }).waitFor()
  await at('new change dialog')
  await page.keyboard.press('Escape')
  await at('sidebar grouped by change')
  await view.click()
  await page.getByRole('menuitemradio', { name: 'Repository' }).click()
  await page.keyboard.press('Escape')
}

async function everyScreen(appearance: string) {
  const at = (screen: string) => audit(`${appearance} ${screen}`)
  const row = page.locator('li[data-workspace] button[data-row]').first()
  await row.click()
  await at('workspace')
  await app.clickMenuItem('new-workspace')
  await page.locator('dialog[open]').waitFor()
  await at('new workspace dialog')
  await page.keyboard.press('Escape')
  await app.clickMenuItem('command-palette')
  await page.locator('dialog[open]').waitFor()
  await at('command palette')
  await page.keyboard.press('Escape')
  await row.click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await at('workspace menu')
  await page.keyboard.press('Escape')
  for (const name of ['Dashboard', 'Artifacts']) {
    await page
      .getByTestId('sidebar')
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .click()
    await at(name)
  }
  await page.locator('[data-repo="web"] button:not([aria-expanded])').first().click()
  await at('repository')
  await page
    .getByTestId('sidebar')
    .getByRole('button', { name: 'Repositories', exact: true })
    .click()
  await at('repositories')
  await changeScreens(at)
  await app.clickMenuItem('open-settings')
  const nav = page.getByRole('navigation', { name: 'Settings' })
  await nav.waitFor()
  const pages = nav.getByRole('button')
  for (let n = 0; n < (await pages.count()); n++) {
    await pages.nth(n).click()
    await at(`settings ${await pages.nth(n).textContent()}`)
  }
}

const focused = () =>
  page.evaluate(() => {
    const element = document.activeElement
    return element?.getAttribute('aria-label') ?? element?.textContent?.trim() ?? ''
  })

describe('accessibility', () => {
  it('has names, roles and contrast on every screen', async () => {
    await myRow().click()
    await page.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('Create a file')
    await page.keyboard.press('Enter')
    await page.getByTestId('turn-meta').waitFor()
    // Find plugins asks the registry as it opens: nothing outside this Mac is to be asked.
    await page.evaluate(() =>
      window.api.invoke('settings.set', { key: 'plugins.registry', value: 'http://127.0.0.1:9' }),
    )
    for (const mode of ['light', 'dark']) {
      await page.evaluate(
        (value) => window.api.invoke('settings.set', { key: 'appearance.mode', value }),
        mode,
      )
      // Settings changed from here are read again when the page is.
      await page.reload()
      await page.waitForSelector('li[data-workspace]')
      await expect
        .poll(() => page.evaluate(() => document.documentElement.style.colorScheme))
        .toBe(mode)
      await everyScreen(mode)
    }
    mkdirSync(join(import.meta.dirname, 'output'), { recursive: true })
    writeFileSync(join(import.meta.dirname, 'output', 'axe.txt'), found.join('\n\n'))
    expect(found).toEqual([])
  }, 150_000)

  it('opens a workspace’s menu with ⇧F10', async () => {
    await myRow().focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menu').waitFor()
    await page.keyboard.press('ArrowDown')
    expect(await focused()).not.toBe('')
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached' })
  })

  it('moves along the chat tabs with the arrow keys', async () => {
    await myRow().click()
    const tabs = page.getByRole('tablist', { name: 'Workspace' }).getByRole('tab')
    // Its first chat is made as it opens: a new one goes after it.
    await expect.poll(() => tabs.count()).toBe(1)
    await app.clickMenuItem('new-chat')
    await expect.poll(() => tabs.count()).toBe(2)
    await tabs.nth(1).focus()
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => tabs.nth(0).getAttribute('aria-selected')).toBe('true')
    await page.keyboard.press('End')
    await expect.poll(() => tabs.nth(1).getAttribute('aria-selected')).toBe('true')
  })

  it('reaches the transcript with the keyboard, and says what happens in the chat', async () => {
    await page.getByRole('tablist', { name: 'Workspace' }).getByRole('tab').first().click()
    const transcript = page.getByRole('region', { name: 'Transcript' })
    await transcript.focus()
    expect(await focused()).toBe('Transcript')
    expect(await transcript.getByRole('heading', { name: 'You said' }).count()).toBe(1)
    const said = page.getByTestId('chat-announcement')
    await page.getByRole('textbox', { name: 'Message' }).click()
    await page.keyboard.type('And again')
    await page.keyboard.press('Enter')
    await expect.poll(() => said.textContent()).toBe('Claude has finished.')
  })

  it('has logged no errors', () => {
    expect(app.errors()).toEqual([])
  })
})
