import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build, with a recorded Claude session: files attached by
 * ⌘U, paste and drop, a long paste as a file, `@` mentions, kept in the draft and sent with
 * the message. (The exact block the agent is given is checked by a unit test.)
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
let workspace: string
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-attach-')))
const violations: string[] = []
/** A 4×4 orange square. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP42iMHRwzEcQCwIhnxcC1m8QAAAABJRU5ErkJggg==',
  'base64',
)

beforeAll(async () => {
  const repo = join(fixtures, 'kiln')
  mkdirSync(join(repo, 'src/glazes'), { recursive: true })
  writeFileSync(join(repo, 'src/glazes/celadon recipe.md'), '# Celadon\n')
  writeFileSync(join(repo, 'src/firing.ts'), 'export const cone = 10\n')
  writeFileSync(join(repo, 'README.md'), '# Kiln\n')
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
  git('add', '.')
  git('commit', '--quiet', '-m', 'x')
  app = await launchApp({ env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text())
  })
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="kiln"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in kiln' }).click()
  await page.locator('[data-repo="kiln"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await page.locator('[data-repo="kiln"] [data-state="ready"] button[data-row]').click()
  await page.locator('[role="tab"][data-chat]').first().click()
  const listed = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
  if (!listed.ok) throw new Error(listed.error.message)
  workspace = listed.value.workspaces[0]?.directoryPath as string
}, 60_000)

afterAll(async () => {
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const message = () => page.getByRole('textbox', { name: 'Message' })
const chips = () => page.getByTestId('composer-attachment')
const names = () => chips().allTextContents()
const menu = () => page.getByRole('listbox', { name: 'Files to mention' })
const options = () => menu().getByRole('option')
/** The saved copy of an attachment, by name. */
const saved = (name: string, root = workspace) => {
  const assets = join(root, '.context/attachments/assets')
  const folder = readdirSync(assets).find((id) => existsSync(join(assets, id, name)))
  return folder ? readFileSync(join(assets, folder, name)) : undefined
}
/** A picture's own width, 0 until it has loaded. */
const width = (image: Locator) =>
  image.evaluate((element) => (element as HTMLImageElement).naturalWidth)

/** Pastes into a message box what a clipboard would hold. */
const paste = (
  content: { text?: string; file?: { name: string; bytes: number[] } },
  within?: Locator,
) =>
  (within ? within.getByRole('textbox', { name: 'Message' }) : message()).evaluate(
    (editor, { text, file }) => {
      const data = new DataTransfer()
      if (text !== undefined) data.setData('text/plain', text)
      if (file) data.items.add(new File([new Uint8Array(file.bytes)], file.name))
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    },
    content,
  )

describe('attachments, end to end in the packaged app', () => {
  it('mentions a file or folder with @', async () => {
    await message().click()
    await page.keyboard.type('Compare @')
    // The top of the tree before anything is typed.
    await expect.poll(() => options().first().textContent()).toBe('src/')
    await page.keyboard.type('celrec')
    await expect.poll(() => options().first().textContent()).toContain('celadon recipe.md')
    await page.keyboard.press('Enter')
    await menu().waitFor({ state: 'detached' })
    await page.keyboard.type('with @fir')
    await expect.poll(() => options().first().textContent()).toContain('firing.ts')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Tab')
    expect(await message().locator('.baton-mention').allTextContents()).toEqual([
      '@celadon recipe.md',
      '@firing.ts',
    ])
    // Esc dismisses the menu and keeps what was typed.
    await page.keyboard.type('and @gla')
    await menu().waitFor()
    await page.keyboard.press('Escape')
    await menu().waitFor({ state: 'detached' })
    // Nothing was sent by any of those keys.
    expect(await page.getByTestId('user-message').count()).toBe(0)
  }, 60_000)

  it('attaches files picked with ⌘U, and takes one off again', async () => {
    const chosen = join(fixtures, 'chosen notes.txt')
    const other = join(fixtures, 'other.csv')
    writeFileSync(chosen, 'chosen')
    writeFileSync(other, 'a,b')
    await app.setPickedFiles([chosen, other])
    await app.clickMenuItem('add-attachment')
    await expect.poll(names).toEqual(['chosen notes.txt', 'other.csv'])
    expect(saved('chosen notes.txt')?.toString()).toBe('chosen')
    await page.getByRole('button', { name: 'Remove other.csv' }).click()
    await expect.poll(names).toEqual(['chosen notes.txt'])
    await expect.poll(() => saved('other.csv')).toBeUndefined()
  }, 60_000)

  it('attaches a pasted picture, a long paste as a file, and a dropped file', async () => {
    const picture = [137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]
    await paste({ file: { name: 'image.png', bytes: picture } })
    await expect.poll(names).toContain('image.png')
    expect([...(saved('image.png') ?? [])]).toEqual(picture)

    const long = Array.from({ length: 120 }, (_, i) => `log line ${i} ✓`).join('\n')
    await paste({ text: long })
    await expect.poll(async () => (await names()).length).toBe(3)
    const text = (await names()).find((name) => name.startsWith('pasted_text_')) as string
    expect(saved(text)?.toString()).toBe(long)
    expect(await message().textContent()).not.toContain('log line')
    // A short paste is just typed in.
    await paste({ text: 'a short one' })
    await expect.poll(() => message().textContent()).toContain('a short one')

    // A file from disk, as Finder gives one: it has a path, so it's copied from there.
    const onDisk = join(fixtures, 'dropped.log')
    writeFileSync(onDisk, 'from disk')
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.type = 'file'
      input.id = 'test-file'
      input.hidden = true
      document.body.append(input)
    })
    await page.locator('#test-file').setInputFiles(onDisk)
    await page.getByTestId('transcript').evaluate((target) => {
      const input = document.querySelector<HTMLInputElement>('#test-file')
      const data = new DataTransfer()
      for (const file of input?.files ?? []) data.items.add(file)
      for (const type of ['dragover', 'drop']) {
        target.dispatchEvent(
          new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
        )
      }
      input?.remove()
    })
    await expect.poll(names).toContain('dropped.log')
    expect(saved('dropped.log')?.toString()).toBe('from disk')
  }, 60_000)

  it('keeps the draft with its mentions and files, and sends them', async () => {
    const before = await names()
    await page.reload()
    await page.waitForSelector('nav[aria-label="Repositories"]')
    await page.locator('[data-repo="kiln"] [data-state="ready"] button[data-row]').click()
    await page.locator('[role="tab"][data-chat]').first().click()
    await expect.poll(names).toEqual(before)
    await expect
      .poll(() => message().locator('.baton-mention').allTextContents())
      .toEqual(['@celadon recipe.md', '@firing.ts'])
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'attachments-draft.png'),
    })

    await message().click()
    await page.keyboard.press('Enter')
    const sent = page.getByTestId('transcript').getByTestId('user-message')
    await expect
      .poll(() => sent.allTextContents(), { timeout: 20_000 })
      .toEqual([expect.stringContaining('Compare @celadon recipe.md with @firing.ts and @gla')])
    expect(await sent.getByTestId('mention').first().getAttribute('title')).toBe(
      'src/glazes/celadon recipe.md',
    )
    const attached = page.getByTestId('transcript').getByTestId('attachment')
    await expect.poll(() => attached.allTextContents()).toEqual(before)
    await expect.poll(() => chips().count()).toBe(0)
    expect(await message().textContent()).toBe('')
    // None of it shows as a change to the project.
    expect(await page.getByTestId('change-count').textContent()).toBe('0')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'attachments-sent.png'),
    })
    expect(violations).toEqual([])
  }, 60_000)

  it('shows pictures, before and after they’re sent', async () => {
    await paste({ file: { name: 'dot.png', bytes: [...PNG] } })
    await expect.poll(names).toEqual(['dot.png'])
    // The chip's picture, really decoded.
    await expect.poll(() => width(chips().locator('img'))).toBe(4)
    await message().click()
    await page.keyboard.press('Enter')
    const preview = page.getByRole('button', { name: 'Preview dot.png' })
    await preview.waitFor({ timeout: 20_000 })
    await expect.poll(() => width(preview.locator('img'))).toBe(4)
    await preview.click()
    const large = page.getByRole('dialog', { name: 'dot.png' })
    await large.waitFor()
    await large.click()
    await large.waitFor({ state: 'hidden' })
    expect(violations).toEqual([])
  }, 60_000)

  it('takes files in the New workspace dialog and gives them to the new workspace', async () => {
    const chosen = join(fixtures, 'brief.md')
    writeFileSync(chosen, '# Brief\n')
    await app.clickMenuItem('new-workspace')
    const dialog = page.getByRole('dialog', { name: 'New workspace' })
    await dialog.waitFor()
    await app.setPickedFiles([chosen])
    await app.clickMenuItem('add-attachment')
    await expect.poll(names).toEqual(['brief.md'])
    await paste({ file: { name: 'dot.png', bytes: [...PNG] } }, dialog)
    await expect.poll(names).toEqual(['brief.md', 'dot.png'])
    await expect.poll(() => width(dialog.locator('img'))).toBe(4)
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'attachments-new-workspace.png'),
    })
    // The chosen file may go before the workspace is ready: it was copied at once.
    rmSync(chosen)
    // Sent with nothing typed.
    await dialog.getByRole('button', { name: 'Create workspace' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await expect
      .poll(() => page.getByTestId('transcript').getByTestId('attachment').allTextContents(), {
        timeout: 30_000,
      })
      .toEqual(['brief.md', 'dot.png'])
    await expect
      .poll(() => page.getByTestId('transcript').getByTestId('turn-meta').count(), {
        timeout: 30_000,
      })
      .toBe(1)
    const listed = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
    if (!listed.ok) throw new Error(listed.error.message)
    const made = listed.value.workspaces.at(-1)?.directoryPath as string
    expect(made).not.toBe(workspace)
    expect(saved('brief.md', made)?.toString()).toBe('# Brief\n')
    expect([...(saved('dot.png', made) ?? [])]).toEqual([...PNG])
    await page.getByRole('button', { name: 'Preview dot.png' }).waitFor()
    // The dialog starts empty again.
    await app.clickMenuItem('new-workspace')
    await dialog.waitFor()
    expect(await chips().count()).toBe(0)
    await page.keyboard.press('Escape')
  }, 90_000)

  it('takes pasted pictures in the New change dialog and gives them to its workspace', async () => {
    const before = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
    if (!before.ok) throw new Error(before.error.message)
    const count = before.value.workspaces.length
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    const dialog = page.getByRole('dialog', { name: 'New change' })
    const goal = dialog.getByRole('textbox', { name: 'What should change?' })
    await goal.fill('Match this colour')
    const pasteInto = () =>
      goal.evaluate(
        (field, bytes) => {
          const data = new DataTransfer()
          data.items.add(new File([new Uint8Array(bytes)], 'dot.png', { type: 'image/png' }))
          field.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
          )
        },
        [...PNG],
      )
    // Cancelled, the picture goes with the dialog.
    await pasteInto()
    await expect.poll(() => dialog.getByTestId('composer-attachment').count()).toBe(1)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'More ways to start' }).click()
    await page.getByRole('menuitem', { name: 'Change…' }).click()
    await goal.fill('Match this colour')
    expect(await dialog.getByTestId('composer-attachment').count()).toBe(0)

    await pasteInto()
    await expect.poll(() => width(dialog.locator('img'))).toBe(4)
    // The text typed stays: the picture isn't pasted into it.
    expect(await goal.inputValue()).toBe('Match this colour')
    await page.screenshot({
      path: join(process.env.BATON_SCREENSHOTS ?? fixtures, 'attachments-new-change.png'),
    })
    await dialog.getByRole('button', { name: 'Create 1 workspace' }).click()
    await dialog.waitFor({ state: 'detached', timeout: 20_000 })
    await expect
      .poll(() => page.getByTestId('transcript').getByTestId('attachment').allTextContents(), {
        timeout: 30_000,
      })
      .toEqual(['dot.png'])
    const listed = await page.evaluate(() => window.api.invoke('workspaces.list', {}))
    if (!listed.ok) throw new Error(listed.error.message)
    expect(listed.value.workspaces).toHaveLength(count + 1)
    const made = listed.value.workspaces.at(-1)?.directoryPath as string
    expect([...(saved('dot.png', made) ?? [])]).toEqual([...PNG])
  }, 90_000)
})
