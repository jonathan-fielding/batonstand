import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Changes at scale in the packaged debug build: 200 workspaces, 50 of them standalone and 150 in
 * 50 changes of three, regrouped four ways in the sidebar; and a change page whose diff is
 * large. The figures are printed, for comparing runs.
 */
const CHANGES = 50
const STANDALONE = 50
/** Generous, as CI is slower than a Mac: it catches a regrouping that takes seconds, not tenths. */
const REGROUP_BUDGET_MS = 3000
const PAGE_BUDGET_MS = 5000

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-scale-')))

function makeRepo(name: string) {
  const repo = join(fixtures, name)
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
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`)
  git('add', '.')
  git('commit', '--quiet', '-m', 'Initial commit')
  return repo
}

beforeAll(async () => {
  app = await launchApp()
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  for (const name of ['alpha', 'beta', 'gamma']) {
    await app.setPickedFolder(makeRepo(name))
    await app.clickMenuItem('add-repository')
    await page.waitForSelector(`[data-repo="${name}"]`)
  }
  const made = await page.evaluate(
    async ({ changes, standalone }) => {
      const repos = await window.api.invoke('repos.list', {})
      if (!repos.ok) return 'no repositories'
      const ids = repos.value.repos.map((r) => r.id)
      for (let n = 0; n < changes; n++) {
        const result = await window.api.invoke('changes.create', {
          title: `Change ${n}`,
          workspaces: ids.map((repoId) => ({ repoId })),
        })
        if (!result.ok) return result.error.message
      }
      for (let n = 0; n < standalone; n++) {
        const result = await window.api.invoke('workspaces.create', { repoId: ids[0] ?? '' })
        if (!result.ok) return result.error.message
      }
      return 'ok'
    },
    { changes: CHANGES, standalone: STANDALONE },
  )
  expect(made).toBe('ok')
  // Set up, every one: waited for here, as expect.poll only works inside a test.
  const deadline = Date.now() + 400_000
  for (;;) {
    const waiting = await page.evaluate(async () => {
      const listed = await window.api.invoke('workspaces.list', {})
      return listed.ok ? listed.value.workspaces.filter((w) => w.state !== 'ready').length : -1
    })
    if (waiting === 0) break
    if (Date.now() > deadline) throw new Error(`${waiting} workspaces still setting up`)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}, 600_000)

afterAll(async () => {
  mkdirSync(join(import.meta.dirname, 'output'), { recursive: true })
  writeFileSync(join(import.meta.dirname, 'output', 'scale.txt'), `${figures.join('\n')}\n`)
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

/** What was measured, kept in e2e/output for comparing runs. */
const figures: string[] = []

async function timed<T>(label: string, budget: number, run: () => Promise<T>): Promise<T> {
  const start = Date.now()
  const result = await run()
  const took = Date.now() - start
  console.log(`[scale] ${label}: ${took} ms`)
  figures.push(`${label}: ${took} ms`)
  expect(took, label).toBeLessThan(budget)
  return result
}

const view = () => page.getByTestId('sidebar').getByRole('button', { name: 'View options' })

describe('the sidebar with 200 workspaces', () => {
  it('regroups each way within the budget', async () => {
    const groupings: [string, () => Promise<unknown>][] = [
      ['Status', () => page.locator('[aria-label^="Workspaces: "]').first().waitFor()],
      [
        'Change',
        () =>
          expect
            .poll(() => page.locator('[data-change]').count(), { timeout: REGROUP_BUDGET_MS })
            .toBe(CHANGES + STANDALONE),
      ],
      ['Ungrouped', () => page.locator('li[data-workspace]').first().waitFor()],
      [
        'Repository',
        () =>
          expect
            .poll(() => page.locator('[data-repo]').count(), { timeout: REGROUP_BUDGET_MS })
            .toBe(3),
      ],
    ]
    for (const [name, done] of groupings) {
      await timed(`group by ${name}`, REGROUP_BUDGET_MS, async () => {
        await view().click()
        await page.getByRole('menuitemradio', { name, exact: true }).click()
        await page.keyboard.press('Escape')
        await done()
      })
    }
  })

  it('opens a change and folds a group quickly', async () => {
    await view().click()
    await page.getByRole('menuitemradio', { name: 'Change', exact: true }).click()
    await page.keyboard.press('Escape')
    await page.locator('[data-change]').first().waitFor()
    await timed('open a change', PAGE_BUDGET_MS, async () => {
      await page.locator('[data-change] button[data-open-change]').first().click()
      await page.locator('[data-change-page]').waitFor()
    })
    await timed('fold a change in the sidebar', REGROUP_BUDGET_MS, async () => {
      const header = page.locator('[data-change]').nth(1).locator('button[aria-expanded]').first()
      await header.click()
      await expect.poll(() => header.getAttribute('aria-expanded')).toBe('false')
    })
  })
})

describe('a change with a large diff', () => {
  it('shows its combined diff within the budget', async () => {
    const info = await page.evaluate(async () => {
      const listed = await window.api.invoke('changes.list', {})
      if (!listed.ok) return undefined
      const [change] = listed.value.changes
      const all = await window.api.invoke('workspaces.list', {})
      if (!change || !all.ok) return undefined
      const first = all.value.workspaces.find((w) => w.id === change.workspaceIds[0])
      return { id: change.id, path: first?.directoryPath }
    })
    expect(info?.path).toBeTruthy()
    // 40 files of 500 lines each.
    for (let n = 0; n < 40; n++) {
      writeFileSync(
        join(info?.path ?? '', `big-${n}.ts`),
        Array.from({ length: 500 }, (_, line) => `export const v${n}_${line} = ${line}`).join('\n'),
      )
    }
    await page.evaluate((id) => window.api.invoke('changes.get', { id }), info?.id ?? '')
    await timed('open the change page with 20,000 new lines', 15_000, async () => {
      await page
        .locator(`[data-change="${info?.id}"] button[data-open-change]`)
        .click({ force: true })
      await page.locator('[data-change-page]').waitFor()
      await expect
        .poll(
          () =>
            page
              .locator('[data-change-page]')
              .getByText(/40 files/)
              .count(),
          {
            timeout: 15_000,
          },
        )
        .toBeGreaterThan(0)
    })
  }, 60_000)
})
