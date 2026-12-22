import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a change across two repositories makes a workspace in each, on
 * one branch, and the sidebar groups them under the change.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-changes-')))

function makeRepo(name: string) {
  const repo = join(fixtures, name)
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args])
  git('init', '--quiet', '--initial-branch', 'main')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'Initial commit',
  )
  return repo
}

beforeAll(async () => {
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  for (const name of ['shop', 'api']) {
    await app.setPickedFolder(makeRepo(name))
    await app.clickMenuItem('add-repository')
    await page.waitForSelector(`[data-repo="${name}"]`)
  }
}, 40_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('changes', () => {
  it('has the Repositories page and a note about changes on the Dashboard', async () => {
    await page.getByRole('button', { name: 'Repositories', exact: true }).click()
    const list = page.getByRole('region', { name: 'Repositories' })
    await list.waitFor()
    await expect.poll(() => list.locator('li[data-repo-row]').count()).toBe(2)
    await page.screenshot({ path: join(import.meta.dirname, 'output', 'repositories-page.png') })
    await page
      .getByTestId('sidebar')
      .getByRole('button', { name: 'Dashboard', exact: true })
      .click()
    const note = page.getByLabel('About changes')
    await note.waitFor()
    await note.getByRole('button', { name: 'How it works' }).click()
    await page
      .getByRole('dialog', { name: "What's a change?" })
      .getByRole('button', { name: 'Cancel' })
      .click()
    await note.getByRole('button', { name: 'Dismiss' }).click()
    await note.waitFor({ state: 'detached' })
  })

  it('starts a change in two repositories and groups them in the sidebar', async () => {
    // The New button's arrow offers a change.
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    const dialog = page.getByRole('dialog', { name: 'New change' })
    await dialog.getByRole('textbox').fill('Add team billing')
    await dialog.getByRole('checkbox', { name: 'shop' }).check()
    await dialog.getByRole('checkbox', { name: 'api' }).check()
    await dialog.getByRole('button', { name: 'Create 2 workspaces' }).click()
    await dialog.waitFor({ state: 'detached' })

    // Two workspaces open on the change's own page, on its Overview.
    const changePage = page.locator('[data-change-page]')
    await changePage.waitFor()
    await expect.poll(() => changePage.locator('li[data-workspace]').count()).toBe(2)
    await changePage.getByRole('textbox', { name: 'Change notes' }).fill('Use the new invoice API')
    await changePage.getByRole('tablist', { name: 'Repositories in the diff' }).waitFor()
    await changePage.getByRole('region', { name: 'Order' }).waitFor()
    await changePage
      .getByRole('region', { name: 'Usage' })
      .or(changePage.getByLabel('Notes'))
      .first()
      .waitFor()

    // The coordinator and the other chats are tabs beside the Overview.
    await changePage.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await changePage.getByTestId('change-chat').waitFor()
    await changePage.getByRole('group', { name: 'Send to' }).waitFor()
    await changePage.getByRole('button', { name: 'New chat in this change' }).click()
    await changePage.getByRole('tab', { name: 'Chat 1' }).waitFor()
    await changePage.getByRole('button', { name: 'Close chat' }).click()
    await changePage.getByRole('tab', { name: 'Chat 1' }).waitFor({ state: 'detached' })
    await changePage.getByRole('tab', { name: 'Overview', exact: true }).click()

    // Another workspace joins the change from its dialog.
    await changePage.getByRole('button', { name: 'Add workspace' }).click()
    const add = page.getByRole('dialog', { name: /^Add a workspace to/ })
    await add.getByLabel('Repository to add').selectOption({ label: 'shop (already has one)' })
    await add.getByRole('button', { name: 'Add workspace' }).click()
    await add.waitFor({ state: 'detached' })
    await expect
      .poll(async () => {
        const listed = await page.evaluate(() => window.api.invoke('changes.list', {}))
        return listed.ok ? listed.value.changes[0]?.workspaceIds.length : 0
      })
      .toBe(3)
    // Grouped by change, the sidebar has them under the change, with how many are ready.
    await page.getByRole('button', { name: 'View options' }).click()
    await page.getByRole('menuitemradio', { name: 'Change' }).click()
    await page.keyboard.press('Escape')
    const change = page.locator('[data-change]')
    await change.waitFor()
    expect(await change.count()).toBe(1)
    await expect.poll(() => change.locator('li[data-workspace]').count()).toBe(3)
  }, 60_000)

  it('shows the change as one card on the Dashboard, which moves as a whole', async () => {
    await page
      .getByTestId('sidebar')
      .getByRole('button', { name: 'Dashboard', exact: true })
      .click()
    const dashboard = page.getByRole('region', { name: 'Dashboard' })
    await dashboard.waitFor()
    const cards = dashboard.locator('li[data-card]')
    await expect.poll(() => cards.count()).toBe(1)
    const card = cards.first()
    expect(await card.getAttribute('data-id')).toMatch(/^change:/)
    expect(await card.getByRole('progressbar', { name: 'Workspaces ready' }).count()).toBe(1)
    // Dropped as a hand would (the events are sent: the real drag misses a card whose agents are
    // still updating it).
    await page.evaluate(() => {
      const card = document.querySelector('li[data-card]') as HTMLElement
      const column = document.querySelector('[data-column="in-review"]') as HTMLElement
      const data = new DataTransfer()
      const fire = (el: HTMLElement, type: string) =>
        el.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
        )
      fire(card, 'dragstart')
      fire(column, 'dragover')
      fire(column, 'drop')
    })
    await expect
      .poll(async () => ({
        moved: await dashboard.locator('[data-column="in-review"] li[data-card]').count(),
        alert: await page.getByRole('alert').allTextContents(),
      }))
      .toEqual({ moved: 1, alert: [] })
  }, 30_000)

  it('adds a workspace of its own to a change from its context menu', async () => {
    await app.setPickedFolder(makeRepo('docs'))
    await app.clickMenuItem('add-repository')
    // The sidebar is grouped by change here, so the repository is found by asking.
    await expect
      .poll(async () => {
        const repos = await page.evaluate(() => window.api.invoke('repos.list', {}))
        return repos.ok && repos.value.repos.some((r) => r.name === 'docs')
      })
      .toBe(true)
    const docs = await page.evaluate(async () => {
      const repos = await window.api.invoke('repos.list', {})
      const id = repos.ok ? repos.value.repos.find((r) => r.name === 'docs')?.id : undefined
      const made = await window.api.invoke('workspaces.create', { repoId: id ?? '' })
      return made.ok ? made.value.workspace : undefined
    })
    const row = page.locator(`li[data-workspace="${docs?.name}"]`)
    await row.waitFor()
    await row.locator('button[data-row]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Start a change from this…' }).waitFor()
    await page.getByRole('menuitem', { name: 'Add to a change' }).hover()
    // The only change it can join is the one made above.
    const title = await page.evaluate(async () => {
      const listed = await window.api.invoke('changes.list', {})
      return listed.ok
        ? (listed.value.changes.find((c) => c.workspaceIds.length === 3)?.title ?? '')
        : ''
    })
    await page.getByRole('menuitem', { name: title, exact: true }).click()
    await expect
      .poll(async () => {
        const listed = await page.evaluate(() => window.api.invoke('changes.list', {}))
        return listed.ok
          ? listed.value.changes.map(
              (c) => c.workspaceIds.includes(docs?.id ?? '') && c.workspaceIds.length,
            )
          : []
      })
      .toContain(4)
  }, 60_000)

  it('archives the whole change after asking', async () => {
    await page.locator('[data-change] button[aria-label^="Open "]').first().click({ force: true })
    await page.locator('[data-change-page]').waitFor()
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: /^Archive “.*”\?$/ })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    await page.screenshot({ path: join(import.meta.dirname, 'output', 'archive-change.png') })
    await dialog.getByRole('button', { name: 'Archive change' }).click()
    await expect
      .poll(
        async () => {
          const listed = await page.evaluate(() => window.api.invoke('changes.list', {}))
          return listed.ok ? listed.value.changes.length : -1
        },
        { timeout: 40_000 },
      )
      .toBe(0)
  }, 60_000)
})
