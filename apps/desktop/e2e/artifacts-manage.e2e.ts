import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * Managing artifacts in the packaged debug build: the Artifacts
 * page, deleting, the template library in Settings, turning artifacts off, and `@` mentions of
 * templates.
 */
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-session.json',
)

let app: RunningApp
let page: Page
const fixtures = realpathSync(mkdtempSync(join(tmpdir(), 'baton-manage-')))
const userData = join(fixtures, 'user-data')
const exported = join(fixtures, 'exported')
let checkout = ''
let workspaceId = ''

const write = (path: string, content: string) => {
  mkdirSync(dirname(join(checkout, path)), { recursive: true })
  writeFileSync(join(checkout, path), content)
}
const nav = (name: string) => page.getByRole('button', { name, exact: true })
const artifactsPage = () => page.locator('section[aria-label="Artifacts"]').first()
const cards = () =>
  artifactsPage()
    .locator('li[data-artifact]')
    .evaluateAll((all) => all.map((card) => card.getAttribute('data-artifact')))
const openSettings = async () => {
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Artifacts' })
    .click()
}
const library = () => page.getByRole('region', { name: 'Templates' })
const card = (name: string) => library().locator(`li[data-template="${name}"]`)
const templateNames = () =>
  library()
    .locator('li[data-template]')
    .evaluateAll((all) => all.map((c) => c.getAttribute('data-template')))
const act = async (template: string, action: string) => {
  await card(template)
    .getByRole('button', { name: `Actions for ${template}` })
    .click()
  await page.getByRole('menuitem', { name: action }).click()
}
const preview = (name: string) =>
  card(name)
    .frameLocator('iframe')
    .locator('main, body')
    .first()
    .textContent({ timeout: 200 })
    .catch(() => null)
const composer = () => page.getByRole('textbox', { name: 'Message' })
const options = () => page.getByRole('option').allTextContents()
const openWorkspace = () =>
  page.locator('[data-repo="atlas"] [data-state="ready"] button[data-row]').click()
const panelTabs = () =>
  page.getByRole('tablist', { name: 'Files shown' }).getByRole('tab').allTextContents()
const shot = (name: string) =>
  page.screenshot({ path: join(process.env.BATON_SCREENSHOTS ?? userData, `${name}.png`) })
const publish = (directory: string) =>
  page.evaluate(
    async (input) => {
      const result = await window.api.invoke('artifacts.publish', input)
      if (!result.ok) throw new Error(result.error.message)
      return result.value.artifact.id
    },
    { workspaceId, directory },
  )

beforeAll(async () => {
  mkdirSync(userData)
  mkdirSync(exported)
  const repo = join(fixtures, 'atlas')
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
  git('commit', '--quiet', '--allow-empty', '-m', 'x')
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="atlas"] > div').hover()
  await page.getByRole('button', { name: 'New workspace in atlas' }).click()
  await page.locator('[data-repo="atlas"] [data-state="ready"]').waitFor({ timeout: 20_000 })
  await openWorkspace()
  const workspace = await page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? listed.value.workspaces[0] : undefined
  })
  checkout = workspace?.directoryPath ?? ''
  workspaceId = workspace?.id ?? ''
  for (const [folder, title] of [
    ['roadmap', 'Road map'],
    ['budget', 'Budget'],
  ] as const) {
    write(`.context/artifacts/${folder}/index.html`, `<title>${title}</title><h1>${title}</h1>`)
    await publish(folder)
  }
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

describe('the Artifacts page', () => {
  it('lists every artifact, previewed and searchable, and opens one', async () => {
    await nav('Artifacts').click()
    await expect.poll(cards).toEqual(['budget', 'roadmap'])
    const thumbnail = artifactsPage().frameLocator('li[data-artifact="roadmap"] iframe')
    await expect.poll(() => thumbnail.locator('h1').textContent()).toBe('Road map')
    await shot('artifacts-page')
    const search = page.getByRole('searchbox', { name: 'Search artifacts' })
    await search.fill('road atlas')
    await expect.poll(cards).toEqual(['roadmap'])
    await search.fill('nothing')
    await page.getByText('No artifacts match.').waitFor()
    await search.fill('')
    await artifactsPage()
      .getByRole('button', { name: /^Road map/ })
      .click()
    await expect.poll(() => page.getByRole('tab', { name: 'Road map' }).count()).toBe(1)
    // Back goes to the page again, and it's in the palette.
    await app.clickMenuItem('navigate-back')
    await expect.poll(cards).toEqual(['budget', 'roadmap'])
  })

  it('deletes after asking, keeping the files', async () => {
    const card = artifactsPage().locator('li[data-artifact="budget"]')
    await card.hover()
    await card.getByRole('button', { name: 'Delete Budget' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete “Budget”?' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(await cards()).toEqual(['budget', 'roadmap'])
    await card.hover()
    await card.getByRole('button', { name: 'Delete Budget' }).click()
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect.poll(cards).toEqual(['roadmap'])
    expect(readdirSync(join(userData, 'artifacts')).filter((n) => n !== 'previews')).toHaveLength(1)
    expect(readFileSync(join(checkout, '.context/artifacts/budget/index.html'), 'utf8')).toContain(
      'Budget',
    )
  })

  it('deletes from the tab, which closes', async () => {
    await openWorkspace()
    await page
      .getByRole('tablist', { name: 'Files shown' })
      .getByRole('tab', { name: 'Artifacts' })
      .click()
    await page
      .getByRole('list', { name: 'Artifacts', exact: true })
      .getByRole('button', { name: /^Road map/ })
      .click()
    await page.getByRole('button', { name: 'Delete artifact' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect.poll(() => page.getByRole('tab', { name: 'Road map' }).count()).toBe(0)
    // Both folders now wait to be published again.
    await page.getByRole('button', { name: 'Publish roadmap' }).waitFor()
    await page.getByRole('button', { name: 'Publish budget' }).waitFor()
  })
})

describe('templates in Settings', () => {
  const BUILT_IN = ['Diagram', 'Performance', 'Sequence diagram', 'Slideshow']

  it('shows the built-in ones drawn with their samples', async () => {
    await openSettings()
    await expect.poll(templateNames).toEqual(BUILT_IN)
    await expect.poll(() => preview('Diagram')).toContain('Web app')
    await expect.poll(() => preview('Performance')).toContain('First paint')
    await shot('templates')
    await card('Diagram').getByRole('button', { name: 'Actions for Diagram' }).click()
    await expect
      .poll(() => page.getByRole('menuitem').allTextContents())
      .toEqual(['Duplicate', 'Export…'])
    await page.keyboard.press('Escape')
  })

  it('makes, edits and restores the user’s own', async () => {
    await library().getByRole('button', { name: 'New template' }).click()
    const dialog = page.getByRole('dialog', { name: 'New template' })
    await dialog.getByLabel('Name').fill('Status note')
    await dialog.getByLabel('Description').fill('A short note')
    await dialog.getByLabel('Instructions').fill('Say how it is going.')
    await dialog.getByLabel('Sample data').fill('{')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await dialog.getByRole('alert').filter({ hasText: 'isn’t JSON' }).waitFor()
    await dialog.getByLabel('Sample data').fill('{"title": "All well"}')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect.poll(templateNames).toEqual([...BUILT_IN, 'Status note'].sort())
    await expect.poll(() => preview('Status note')).toContain('All well')

    await act('Status note', 'Edit')
    const editor = page.getByRole('dialog', { name: 'Edit template' })
    await expect
      .poll(() => editor.getByLabel('Instructions').inputValue())
      .toBe('Say how it is going.')
    await editor.getByLabel('Sample data').fill('{"title": "Changed"}')
    await editor.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => preview('Status note')).toContain('Changed')

    await act('Status note', 'History')
    const history = page.getByRole('dialog', { name: 'History of Status note' })
    await expect.poll(() => history.getByRole('listitem').count()).toBe(2)
    await history.getByRole('button', { name: 'Restore version 1' }).click()
    await expect.poll(() => history.getByRole('listitem').count()).toBe(3)
    await history.getByRole('button', { name: 'Close' }).click()
    await expect.poll(() => preview('Status note')).toContain('All well')
  })

  it('exports, imports, duplicates and deletes', async () => {
    await app.setPickedFolder(exported)
    await act('Status note', 'Export…')
    await page.getByRole('status').filter({ hasText: 'Saved' }).waitFor()
    expect(readdirSync(exported)).toEqual(['Status note.artifact-template.json'])
    const file = join(exported, 'Status note.artifact-template.json')
    const junk = join(exported, 'junk.json')
    writeFileSync(junk, 'not a template')
    await app.setPickedFiles([file, junk])
    await library().getByRole('button', { name: 'Import…' }).click()
    await page
      .getByRole('status')
      .filter({ hasText: 'Imported Status note 2. junk.json wasn’t imported' })
      .waitFor()
    await act('Diagram', 'Duplicate')
    await expect
      .poll(templateNames)
      .toEqual([...BUILT_IN, 'Diagram copy', 'Status note', 'Status note 2'].sort())
    await expect.poll(() => preview('Diagram copy')).toContain('Web app')
    await act('Status note 2', 'Delete')
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect.poll(() => card('Status note 2').count()).toBe(0)
  })
})

describe('mentioning a template', () => {
  it('offers the enabled ones after @, and sends the mention', async () => {
    await card('Slideshow').getByRole('checkbox').click()
    await expect.poll(() => card('Slideshow').getByRole('checkbox').isChecked()).toBe(false)
    await openWorkspace()
    await page.locator('[role="tab"][data-chat]').click()
    await composer().click()
    await page.keyboard.type('Please use @s')
    await expect.poll(async () => (await options()).join('|')).toContain('Status note')
    const offered = (await options()).join('|')
    expect(offered).toContain('Sequence diagram')
    expect(offered).not.toContain('Slideshow')
    await page.keyboard.type('tat')
    await expect.poll(async () => (await options())[0]).toContain('Status note')
    await shot('mention-template')
    await page.keyboard.press('Enter')
    await expect.poll(async () => composer().textContent()).toContain('@Status note')
    await page.keyboard.press('Enter')
    const sent = page.getByTestId('user-message').getByTestId('mention')
    await expect.poll(() => sent.textContent()).toBe('@Status note')
    expect(await sent.getAttribute('title')).toBe('Artifact template')
    await expect.poll(() => page.getByTestId('turn-meta').count(), { timeout: 20_000 }).toBe(1)
  })
})

describe('turning artifacts off', () => {
  const enabled = () => page.getByRole('checkbox', { name: 'Enable artifacts' })
  const tabShown = () => page.getByRole('checkbox', { name: 'Show Artifacts tab' })

  it('can hide just the tab', async () => {
    await openSettings()
    await tabShown().click()
    await expect.poll(() => tabShown().isChecked()).toBe(false)
    await openWorkspace()
    await expect.poll(panelTabs).toEqual(['All files', 'Changes0'])
    expect(await nav('Artifacts').count()).toBe(1)
    await openSettings()
    await tabShown().click()
    await expect.poll(() => tabShown().isChecked()).toBe(true)
  })

  it('takes away the page, the tab, the tools and the mentions', async () => {
    await publish('roadmap')
    await openWorkspace()
    await page
      .getByRole('tablist', { name: 'Files shown' })
      .getByRole('tab', { name: 'Artifacts' })
      .click()
    await page
      .getByRole('list', { name: 'Artifacts', exact: true })
      .getByRole('button', { name: /^Road map/ })
      .click()
    await openSettings()
    await enabled().click()
    await expect.poll(() => tabShown().isDisabled()).toBe(true)
    await expect.poll(() => library().count()).toBe(0)
    await expect.poll(() => nav('Artifacts').count()).toBe(1)
    // The only "Artifacts" button left is the settings menu's own.
    expect(
      await page
        .getByRole('navigation', { name: 'Settings' })
        .getByRole('button', { name: 'Artifacts' })
        .count(),
    ).toBe(1)
    await shot('artifacts-off')
    await openWorkspace()
    await expect.poll(panelTabs).toEqual(['All files', 'Changes0'])
    expect(await page.getByRole('tab', { name: 'Road map' }).count()).toBe(0)
    await page.locator('[role="tab"][data-chat]').click()
    await composer().click()
    await page.keyboard.type('@Diag')
    await page.getByText('No matching files').waitFor()
    await composer().fill('')
    await expect(publish('roadmap')).rejects.toThrow('turned off')
  })

  it('brings everything back when turned on again', async () => {
    await openSettings()
    await enabled().click()
    await library().waitFor()
    await nav('Artifacts').first().click()
    await openWorkspace()
    await expect.poll(panelTabs).toEqual(['Artifacts', 'All files', 'Changes0'])
  })
})
