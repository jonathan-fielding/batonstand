import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * The fixture transcripts render in the gallery page of the packaged debug
 * build, and match ARIA snapshots (collapsed and expanded). Screenshots for a human to look at
 * go to e2e/output/.
 */
let app: RunningApp
let page: Page
const consoleErrors: string[] = []
const output = join(import.meta.dirname, 'output')

beforeAll(async () => {
  app = await launchApp()
  page = app.page
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  await page.setViewportSize({ width: 900, height: 900 })
  await page.goto('app://batonstand/gallery.html')
  await page.getByRole('heading', { name: 'Transcript gallery' }).waitFor()
  // The Markdown code block and the Bash command highlight once their grammars load.
  await page.locator('pre[data-language="typescript"][data-highlighted="true"]').waitFor()
}, 60_000)

afterAll(async () => {
  await app?.close()
})

const main = () => page.getByRole('main')
const card = (tool: string, n = 0) => page.locator(`[data-tool="${tool}"]`).nth(n)

async function screenshot(name: string) {
  mkdirSync(output, { recursive: true })
  // The gallery scrolls inside its own container: grow the window to fit it, then put it back.
  const height = await page
    .locator('main')
    .evaluate((el) => (el.parentElement?.scrollHeight ?? 0) + 60)
  await page.setViewportSize({ width: 900, height })
  writeFileSync(join(output, `${name}.png`), await page.screenshot())
  await page.setViewportSize({ width: 900, height: 900 })
}

describe('transcript gallery', () => {
  it('renders every fixture, collapsed, matching the snapshot', async () => {
    expect(await page.locator('section[data-fixture]').count()).toBe(7)
    expect(await page.locator('[data-testid="diff"]').count()).toBe(0)
    await expect(await main().ariaSnapshot()).toMatchFileSnapshot(
      '__snapshots__/transcript-collapsed.aria.yml',
    )
    await screenshot('transcript-collapsed-light')
  })

  it('highlights code with the theme’s colours, in both appearances', async () => {
    const keyword = page.locator('pre[data-language="typescript"] span[style]').first()
    const light = await keyword.evaluate((el) => getComputedStyle(el).color)
    await page.getByLabel('Dark').check()
    await expect.poll(() => keyword.evaluate((el) => getComputedStyle(el).color)).not.toBe(light)
    await screenshot('transcript-collapsed-dark')
    await page.getByLabel('Dark').uncheck()
  })

  it('folds a finished turn, and opens one card, remembering it per tool call', async () => {
    const turn = page.locator('[data-fixture="every-card"]')
    expect(await turn.locator('[data-tool="Edit"]').count()).toBe(0)
    await turn.getByTestId('turn-summary').getByRole('button').first().click()
    // Its tool calls are in groups of their own inside.
    for (const group of await turn.getByTestId('tool-group').all()) {
      await group.getByRole('button').first().click()
    }
    const edit = card('Edit')
    await edit.getByRole('button').first().click()
    expect(await edit.getByTestId('diff').locator('[data-change="added"]').textContent()).toContain(
      '// Subtracts b from a.',
    )
    expect(await card('Edit', 1).getByTestId('diff').count()).toBe(0)
    await edit.getByRole('button').first().click()
    expect(await edit.getByTestId('diff').count()).toBe(0)
  })

  it('expands everything, matching the snapshot', async () => {
    await page.getByLabel('Expand all').check()
    await page.locator('pre[data-language="bash"][data-highlighted="true"]').first().waitFor()
    // Edit with a real patch, Edit from old/new strings, and two Writes.
    expect(await page.locator('[data-testid="diff"]').count()).toBe(4)
    // Write shows the first 2,000 characters of a long file until "Show more".
    const changelog = card('Write', 1)
    const shown = await changelog.locator('[data-change="added"]').count()
    await changelog.getByRole('button', { name: 'Show more' }).click()
    expect(await changelog.locator('[data-change="added"]').count()).toBe(122)
    expect(shown).toBeLessThan(122)
    await changelog.getByRole('button', { name: 'Show less' }).click()
    // Read numbers lines from its offset.
    expect(await card('Read', 1).locator('pre').textContent()).toMatch(/^5export function sub/)
    await expect(await main().ariaSnapshot()).toMatchFileSnapshot(
      '__snapshots__/transcript-expanded.aria.yml',
    )
    await screenshot('transcript-expanded-light')
  })

  it('logs no errors (no content security policy violations)', () => {
    expect(consoleErrors).toEqual([])
  })
})
