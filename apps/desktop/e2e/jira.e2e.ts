import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ACCESS_TOKEN, createFakeJira } from '@batonstand/jira/fake-jira'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: the Jira extension, loaded from a folder, imports a
 * board's tickets, shows the board and assigns one to the agent. Jira is a stand-in for Data
 * Center on this Mac, an address the user is asked to allow, and the agent is a recording.
 * Jira Cloud, whose addresses can't be stood in for here, is covered by the extension's tests.
 */
let app: RunningApp
let page: Page
let site: { url: string; close(): Promise<void> }
const jira = createFakeJira()
const fixtures = mkdtempSync(join(tmpdir(), 'baton-jira-'))
const userData = join(fixtures, 'data')
const plugin = join(fixtures, 'jira')
const SOURCE = join(import.meta.dirname, '../../../plugins/jira')
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-plan-and-question.json',
)
const NAME = '@batonstand/jira'
const hash = createHash('sha256').update(NAME).digest('hex').slice(0, 6)
const folder = `.context/ext/batonstand-jira-${hash}`
/** The MCP server that holds its tools. */
const SERVER = `ext_jira_${hash}`

beforeAll(async () => {
  execFileSync('pnpm', ['run', 'build'], { cwd: SOURCE, stdio: 'pipe' })
  jira.settings.deployment = 'datacenter'
  site = await jira.listen()
  for (const path of ['package.json', 'README.md', 'LICENSE', 'dist/host.js']) {
    cpSync(join(SOURCE, path), join(plugin, path))
  }

  mkdirSync(userData)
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
  await page.locator('[data-repo="atlas"]').waitFor()
}, 120_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  await site?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined
const board = () => page.getByTestId('extension-board')
const card = (id: string) => board().locator(`[data-card="${id}"]`)
const column = (title: string) =>
  board()
    .locator('[data-column]')
    .filter({ has: page.getByRole('heading', { name: title }) })
const inColumn = (title: string) =>
  column(title)
    .locator('[data-card]')
    .evaluateAll((cards) => cards.map((one) => one.getAttribute('data-card')))
const choose = async (id: string, title: string, item: string) => {
  await card(id).hover()
  await card(id)
    .getByRole('button', { name: `Options for ${title}` })
    .click()
  await page.getByRole('menuitem', { name: item }).click()
}
const workspaces = () =>
  page.evaluate(async () => {
    const listed = await window.api.invoke('workspaces.list', {})
    return listed.ok ? listed.value.workspaces : []
  })
const openSettings = async () => {
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Installed plugins' })
    .click()
  return page.getByRole('region', { name: 'Installed plugins' })
}
const comments = () =>
  jira.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/comment'))
const openWorkspace = async () => {
  await page.locator('[data-repo="atlas"] [data-state="ready"] button[data-row]').click()
  await page.getByRole('textbox', { name: 'Message' }).waitFor()
}
const say = async (message: string) => {
  const composer = page.getByRole('textbox', { name: 'Message' })
  await composer.click()
  await composer.pressSequentially(message)
  await composer.press('Enter')
}
const turns = () => page.getByTestId('transcript').getByTestId('turn-meta').count()

/** A recorded turn in which the agent reads a ticket and comments on it; the calls really run. */
function toolTurn(turnId: string) {
  const session_id = '55555555-5555-4555-8555-000000000001'
  let n = 0
  const common = () => ({
    session_id,
    uuid: `00000000-0000-4000-8000-${turnId}${String(++n).padStart(8, '0')}`,
    parent_tool_use_id: null,
  })
  const call = (tool: string, input: Record<string, unknown>) => {
    const id = `${turnId}-${tool}`
    return [
      {
        type: 'assistant',
        ...common(),
        message: {
          id: `msg_${id}`,
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: `mcp__${SERVER}__${tool}`, input }],
        },
      },
      {
        type: 'user',
        ...common(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: 'not run' }],
        },
      },
    ]
  }
  return {
    turnId,
    prompt: turnId,
    runTools: true,
    messages: [
      { type: 'system', subtype: 'init', ...common(), cwd: '/w', model: 'claude-haiku-5-5' },
      ...call('jira_get_issue', { key: 'AB-1' }),
      ...call('jira_add_comment', { key: 'AB-1', text: 'Looks done.\nSee the branch.' }),
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done.',
        num_turns: 1,
        duration_ms: 100,
        ...common(),
      },
    ],
  }
}

describe('the Jira extension in the packaged app', () => {
  it('installs from its folder, saying what it asks to do', async () => {
    await app.clickMenuItem('find-plugins')
    const find = page.getByRole('region', { name: 'Find plugins' })
    await app.setPickedFolder(plugin)
    await find.getByRole('button', { name: 'Load from folder…' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor({ timeout: 15_000 })
    expect(await dialog.textContent()).toContain(`From the folder ${plugin}`)
    const asked = await dialog.getByRole('list', { name: 'Permissions' }).textContent()
    expect(asked).toContain('Connect to https://*.atlassian.net')
    expect(asked).toContain('Ask you to let it connect to other addresses, one at a time')
    expect(asked).toContain('Look up text matching [A-Z][A-Z0-9]+-\\d+ in the messages you send')
    expect(asked).toContain('jira_get_issue, which it says only reads')
    expect(asked).toContain('jira_add_comment, asking you before each use')
    expect(asked).toContain('Ask Claude questions of its own, using your Claude account')
    await shot('jira-install')
    await dialog.getByRole('button', { name: 'Install' }).click()
    const settings = await openSettings()
    const installed = settings.locator(`[data-plugin="${NAME}"]`)
    await installed.getByRole('button', { name: 'Reload' }).waitFor()
    expect(await installed.textContent()).toContain(`From the folder ${plugin}`)
    await shot('jira-settings')
  }, 30_000)

  it('connects when its board is first opened, hiding the token, once allowed to', async () => {
    await page.getByRole('button', { name: 'Jira', exact: true }).click()
    const connect = page.getByRole('dialog', { name: 'Connect to Jira' })
    await connect.waitFor({ timeout: 15_000 })
    await connect.getByRole('textbox', { name: /^Jira’s address/ }).fill(site.url)
    const token = connect.getByLabel('API token, or personal access token')
    expect(await token.getAttribute('type')).toBe('password')
    await token.fill(ACCESS_TOKEN)
    await shot('jira-connect')
    await connect.getByRole('button', { name: 'Connect' }).click()
    // The app's own question, before anything is sent there.
    const allow = page.getByRole('dialog', { name: 'Allow a connection?' })
    await allow.waitFor()
    expect(await allow.textContent()).toContain(`${NAME} asks to connect to ${site.url}`)
    expect(await allow.textContent()).not.toContain('Asked by')
    expect(jira.requests).toEqual([])
    await shot('jira-allow')
    await allow.getByRole('button', { name: 'Allow' }).click()
    const chooser = page.getByRole('dialog', { name: 'Add a Jira board' })
    await chooser.getByRole('button', { name: 'Show board' }).click()
    await card('AB-1').waitFor({ timeout: 15_000 })
    expect(await inColumn('To Do')).toEqual(['AB-1', 'AB-2'])
    expect(await card('AB-1').textContent()).toContain('Fix the sign-in form')
    expect(await card('AB-1').textContent()).toContain('Sam')
    await shot('jira-board')
  }, 40_000)

  it('moves tickets in Jira, and says what Jira won’t allow', async () => {
    await choose('AB-2', 'Write the guide', 'Move to')
    await page.getByRole('menuitem', { name: 'In Review' }).click()
    await expect.poll(() => jira.statusName('AB-2')).toBe('In Review')
    await expect.poll(() => inColumn('In Review')).toEqual(['AB-2'])
    await choose('AB-1', 'Fix the sign-in form', 'Move to')
    await page.getByRole('menuitem', { name: 'Done' }).click()
    await expect
      .poll(() => board().getByRole('alert').textContent())
      .toContain('Jira doesn’t allow moving AB-1 to Done')
    await expect.poll(() => inColumn('To Do')).toEqual(['AB-1'])
  })

  it('groups tickets in swimlanes, and switches between boards', async () => {
    const lanes = () =>
      board()
        .locator('[data-lane]')
        .evaluateAll((all) =>
          all.map((lane) => [
            lane.getAttribute('aria-label'),
            [...lane.querySelectorAll('[data-card]')].map((one) => one.getAttribute('data-card')),
          ]),
        )
    const swimlanes = board().getByRole('combobox', { name: 'Swimlanes' })
    await swimlanes.selectOption('priority')
    await expect.poll(lanes).toEqual([['Medium', ['AB-1', 'AB-2']]])
    await shot('jira-swimlanes')
    // A lane folds away.
    const medium = board().getByRole('button', { name: /^Medium/ })
    await medium.click()
    expect(await medium.getAttribute('aria-expanded')).toBe('false')
    await expect.poll(() => card('AB-1').count()).toBe(0)
    await medium.click()
    await card('AB-1').waitFor()
    // An epic names its row, empty until it has tickets, with a button to write one.
    jira.issues.push({ key: 'AB-9', summary: 'Sign-in', status: '1', type: 'Epic', comments: [] })
    await swimlanes.selectOption('epic')
    await board().getByRole('button', { name: 'Refresh' }).click()
    await expect.poll(lanes).toContainEqual(['Sign-in', []])
    await shot('jira-epics')
    await board().getByRole('button', { name: 'New ticket in Sign-in' }).click()
    const wanted = page.getByRole('dialog', { name: 'New ticket' })
    await wanted.getByRole('textbox', { name: 'What do you need?' }).fill('Offer passkeys')
    await shot('jira-new-ticket')
    await wanted.getByRole('button', { name: 'Next' }).click()
    const check = page.getByRole('dialog', { name: 'Preview: new ticket' })
    await check.waitFor({ timeout: 15_000 })
    await check.getByRole('textbox', { name: 'Summary' }).fill('Offer passkeys')
    await shot('jira-new-ticket-draft')
    await check.getByRole('button', { name: 'Create ticket' }).click()
    await expect.poll(() => jira.issues.at(-1)?.parent).toBe('AB-9')
    await expect.poll(lanes).toContainEqual(['Sign-in', [jira.issues.at(-1)?.key]])
    // Out of the way of what follows.
    jira.issues.splice(-2)
    await swimlanes.selectOption('none')
    await board().getByRole('button', { name: 'Refresh' }).click()
    await expect.poll(() => inColumn('To Do')).toEqual(['AB-1'])

    jira.issues.push({ key: 'BE-1', summary: 'Light it', status: '1', type: 'Task', comments: [] })
    const boards = board().getByRole('combobox', { name: 'Board' })
    await boards.selectOption('add')
    const chooser = page.getByRole('dialog', { name: 'Add a Jira board' })
    await chooser.getByRole('combobox').selectOption('8')
    await chooser.getByRole('button', { name: 'Show board' }).click()
    await card('BE-1').waitFor({ timeout: 15_000 })
    expect(await card('AB-1').count()).toBe(0)
    expect(await boards.inputValue()).toBe('8')
    await boards.selectOption('7')
    await card('AB-1').waitFor({ timeout: 15_000 })
    expect(await card('BE-1').count()).toBe(0)
  }, 40_000)

  it('assigns a ticket to the agent, as a change', async () => {
    await choose('AB-1', 'Fix the sign-in form', 'Assign to Claude…')
    const dialog = page.getByRole('dialog', { name: 'Start a change: AB-1: Fix the sign-in form' })
    await dialog.waitFor({ timeout: 15_000 })
    expect(await dialog.textContent()).toContain('Linked to AB-1')
    expect(await dialog.getByRole('textbox', { name: 'What should change?' }).inputValue()).toBe(
      'Fix the sign-in form',
    )
    await shot('jira-assign')
    await dialog.getByRole('button', { name: 'Create 1 workspace' }).click()
    await expect.poll(() => inColumn('In Progress'), { timeout: 20_000 }).toEqual(['AB-1'])
    await expect.poll(async () => (await workspaces())[0]?.state, { timeout: 20_000 }).toBe('ready')
    const [workspace] = await workspaces()
    await expect
      .poll(() => card('AB-1').getByTestId('card-workspace').textContent(), { timeout: 20_000 })
      .toBe(workspace?.name)
    await expect.poll(() => comments().length).toBe(1)
    // The move Jira refused is old news now.
    expect(await board().getByRole('alert').textContent()).toBe('')
    expect(JSON.stringify(comments()[0]?.body)).toContain('in the change')
    const file = join(workspace?.directoryPath ?? '', folder, 'AB-1.md')
    // Written once the workspace is set up, as the agent starts.
    await expect.poll(() => existsSync(file), { timeout: 20_000 }).toBe(true)
    const ticket = readFileSync(file, 'utf8')
    expect(ticket).toContain('# AB-1: Fix the sign-in form')
    expect(ticket).toContain('The button does nothing.')
    expect(ticket).toContain('Signing in works.')
    await shot('jira-assigned')
  }, 60_000)

  it('gives the agent the ticket in plan mode, and mentioned tickets as files', async () => {
    // A click shows the ticket, with a button to the workspace working on it.
    await card('AB-1')
      .getByRole('button', { name: /Fix the sign-in form/ })
      .first()
      .click()
    const [started] = await workspaces()
    await page
      .getByTestId('card-details')
      .getByRole('button', { name: `Open ${started?.name}` })
      .click()
    const plan = page.locator('[data-testid="approval"][data-kind="plan"]')
    await plan.waitFor({ timeout: 30_000 })
    await shot('jira-plan')
    await plan.focus()
    await page.keyboard.press('Meta+Shift+Enter')
    await expect
      .poll(() => page.getByTestId('transcript').getByTestId('turn-meta').count(), {
        timeout: 20_000,
      })
      .toBe(1)
    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.click()
    await composer.pressSequentially('See #guide')
    const menu = page.getByRole('listbox', { name: 'Things to mention' })
    await menu.getByRole('option', { name: /Write the guide/ }).waitFor()
    await shot('jira-mention')
    await composer.press('Enter')
    await menu.waitFor({ state: 'detached' })
    await composer.pressSequentially('and AB-1, in UTF-8')
    await composer.press('Enter')
    await page.getByTestId('user-message').nth(1).waitFor({ timeout: 15_000 })
    const [workspace] = await workspaces()
    const file = (key: string) =>
      readFileSync(join(workspace?.directoryPath ?? '', folder, `${key}.md`), 'utf8')
    expect(file('AB-2')).toContain('# AB-2: Write the guide')
    // Read afresh: it has moved since the workspace started.
    expect(file('AB-1')).toContain('- Status: In Progress')
  }, 60_000)

  it('reloads from its folder, keeping its connection', async () => {
    const settings = await openSettings()
    const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'))
    manifest.version = '1.0.1'
    writeFileSync(join(plugin, 'package.json'), JSON.stringify(manifest))
    const installed = settings.locator(`[data-plugin="${NAME}"]`)
    await installed.getByRole('button', { name: 'Reload' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Reload' }).click()
    await expect.poll(() => installed.getByRole('heading').textContent()).toContain('1.0.1')
    await page.getByRole('button', { name: 'Jira', exact: true }).click()
    await card('AB-1').waitFor({ timeout: 20_000 })
    expect(await page.getByRole('dialog').count()).toBe(0)
    const [workspace] = await workspaces()
    await expect
      .poll(() => card('AB-1').getByTestId('card-workspace').textContent())
      .toBe(workspace?.name)
  }, 40_000)

  it('gives chats its tools, showing a comment before it’s posted', async () => {
    const recording = join(fixtures, 'tools.json')
    writeFileSync(recording, JSON.stringify({ turns: [toolTurn('0001'), toolTurn('0002')] }))
    await app.close()
    app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: recording } })
    page = app.page
    await openWorkspace()
    const read = () => jira.requests.filter((r) => r.path.endsWith('/issue/AB-1'))
    const before = comments().length
    const readBefore = read().length
    await say('Comment on the ticket')
    const approval = page.getByTestId('approval')
    await approval.waitFor({ timeout: 30_000 })
    const asked = (await approval.textContent()) ?? ''
    expect(asked).toContain('Claude wants to use Jira add comment')
    expect(asked).toContain(`A tool of the extension ${NAME} that may change things`)
    // All it would send, not the first of it.
    expect(asked).toContain('key: AB-1')
    expect(asked).toContain('text: Looks done.\n    See the branch.')
    // The ticket was read without asking; nothing is posted yet.
    expect(read().length).toBeGreaterThan(readBefore)
    expect(comments()).toHaveLength(before)
    await shot('jira-tool-approval')
    await approval.getByRole('button', { name: /^Allow/ }).click()
    await expect.poll(() => comments().length).toBe(before + 1)
    expect(JSON.stringify(comments().at(-1)?.body)).toContain('Looks done.\\nSee the branch.')
    await page.getByRole('button', { name: 'Stop' }).waitFor({ state: 'detached', timeout: 20_000 })
    await shot('jira-tool-used')
  }, 60_000)

  it('does nothing in a repository it’s turned off in', async () => {
    await page.locator('[data-repo="atlas"] > div > button:not([aria-expanded])').first().click()
    const form = page.getByRole('region', { name: 'Repository atlas' })
    const use = form.getByRole('checkbox', { name: `Use ${NAME} in this repository` })
    expect(await use.isChecked()).toBe(true)
    await use.click()
    await shot('jira-repository')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => form.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true)

    await openWorkspace()
    const before = jira.requests.length
    const ended = await turns()
    // Neither the typed key nor the agent’s calls reach Jira.
    await say('Read AB-1 again')
    await expect.poll(turns, { timeout: 20_000 }).toBeGreaterThan(ended)
    expect(await page.getByTestId('approval').count()).toBe(0)
    expect(jira.requests).toHaveLength(before)

    await page.getByRole('button', { name: 'Jira', exact: true }).click()
    await choose('AB-2', 'Write the guide', 'Assign to Claude…')
    await expect
      .poll(() => board().getByRole('alert').textContent())
      .toContain('Jira has no repository to work in')
    await shot('jira-repository-off')
  }, 60_000)

  it('can’t reach an address once the user takes it back', async () => {
    const settings = await openSettings()
    const allowed = settings.getByRole('list', { name: 'Addresses you allowed' })
    expect(await allowed.textContent()).toContain(site.url)
    await shot('jira-addresses')
    await allowed.getByRole('button', { name: 'Forget' }).click()
    await allowed.waitFor({ state: 'detached' })
    const before = jira.requests.length
    await page.getByRole('button', { name: 'Jira', exact: true }).click()
    await board().getByRole('button', { name: 'Refresh' }).click()
    await expect
      .poll(() => board().getByRole('alert').textContent())
      .toContain(`isn’t allowed to connect to ${site.url}`)
    expect(jira.requests).toHaveLength(before)
  }, 30_000)
})
