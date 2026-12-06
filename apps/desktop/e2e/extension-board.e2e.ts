import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeRegistry, extensionPackage } from '@batonstand/backend/fake-npm'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchApp, type RunningApp } from './app.ts'

/**
 * In the packaged debug build: a test extension fills a Board and starts a workspace
 * from a card, whose chat starts in plan mode. Also its dialog, the card following the
 * workspace through app events, moving cards, and mentions, picked after `#` or just typed,
 * that reach the agent as files. The agent is a recording.
 */
let app: RunningApp
let page: Page
let npm: Awaited<ReturnType<typeof createFakeRegistry>>
const fixtures = mkdtempSync(join(tmpdir(), 'baton-board-'))
const userData = join(fixtures, 'data')
const RECORDING = join(
  import.meta.dirname,
  '../../../packages/agent-claude/src/fixtures/claude-plan-and-question.json',
)

const HOST = `
export function activate(ctx) {
  let changed = () => {}
  const states = new Map()
  const cards = [
    {
      id: 'AB-1', columnId: 'todo', title: 'Fix the sign-in form', subtitle: 'AB-1',
      badges: ['Bug'], assignee: 'Sam', url: 'https://example.com/AB-1',
    },
    { id: 'AB-2', columnId: 'todo', title: 'Write the guide', subtitle: 'AB-2' },
  ]
  ctx.boards.registerProvider('issues', {
    getColumns: () => [
      { id: 'todo', title: 'To do' },
      { id: 'doing', title: 'Doing', wipLimit: 1 },
    ],
    getCards: () => Promise.all(cards.map(async (card) => {
      const linked = await ctx.storage.kv.get(card.id)
      const state = states.get(linked)
      return {
        ...card,
        linkedWorkspaceId: linked,
        badges: [...(card.badges ?? []), ...(state ? ['Agent ' + state] : [])],
      }
    })),
    moveCard: (id, columnId) => {
      cards.find((card) => card.id === id).columnId = columnId
      changed()
    },
    getCardDetails: (id) => ({
      facts: [{ label: 'Reporter', value: 'Alex' }],
      body: '## Steps\\n\\n- Write about ' + id + '\\n\\n<b>raw</b>',
    }),
    actions: [{ id: 'start', title: 'Start work' }, { id: 'show', title: 'Show its workspace' }],
    runAction: async (action, id) => {
      if (action === 'show') {
        await ctx.ui.openWorkspace(await ctx.storage.kv.get(id))
        return
      }
      const repositories = await ctx.repositories.list()
      const answer = await ctx.ui.showDialog({
        title: 'Start ' + id,
        message: 'Claude works on it in a new workspace.',
        confirmLabel: 'Start',
        fields: [
          {
            id: 'repository', label: 'Repository', type: 'select',
            options: repositories.map((r) => ({ value: r.id, label: r.name })),
          },
          { id: 'message', label: 'First message', type: 'multiline', required: true },
        ],
      })
      if (!answer) return
      const { workspace } = await ctx.workspaces.create({
        repositoryId: answer.repository,
        name: id.toLowerCase(),
        branch: 'work/' + id,
        firstSession: { message: answer.message, title: id },
        files: [{ path: 'ticket.md', contents: '# ' + id }],
      })
      await ctx.storage.kv.set(id, workspace.id)
      cards.find((card) => card.id === id).columnId = 'doing'
      changed()
    },
    onDidChange: (listener) => {
      changed = listener
      return { dispose() {} }
    },
  })
  ctx.mentions.registerProvider('issues', {
    search: (query) => cards
      .filter((card) => card.id.toLowerCase().includes(query.toLowerCase()))
      .map((card) => ({ id: card.id, label: card.id, detail: card.title })),
    resolve: (id) => ({ filename: id + '.md', contents: 'The details of ' + id }),
  })
  ctx.events.on('session.state', ({ workspaceId, state }) => {
    states.set(workspaceId, state)
    changed()
  })
}
`

const NAME = 'acme-tracker'
const folder = `.context/ext/${NAME}-${createHash('sha256').update(NAME).digest('hex').slice(0, 6)}`

beforeAll(async () => {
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
  npm = await createFakeRegistry()
  npm.publish(
    extensionPackage(NAME, '1.0.0', {
      main: HOST,
      permissions: {
        workspaces: ['read', 'create'],
        events: ['session.state'],
        workspaceContext: true,
      },
      contributes: {
        pages: [{ id: 'issues', title: 'Issues', icon: 'kanban' }],
        sidebar: [{ page: 'issues' }],
        boards: [{ id: 'issues', provider: 'issues' }],
        mentions: [{ trigger: '#', provider: 'issues', pattern: 'AB-\\d+' }],
      },
    }),
  )
  app = await launchApp({ userData, env: { BATON_TEST_AGENT_RECORDING: RECORDING } })
  page = app.page
  await page.waitForSelector('nav[aria-label="Repositories"]')
  await app.setPickedFolder(repo)
  await app.clickMenuItem('add-repository')
  await page.locator('[data-repo="atlas"]').waitFor()
  await app.clickMenuItem('open-settings')
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Plugin options' })
    .click()
  const settings = page.getByRole('region', { name: 'Plugin options' })
  await settings.getByRole('textbox', { name: 'Registry address' }).fill(npm.url)
  await settings.getByRole('button', { name: 'Save' }).click()
  await settings.locator('button:disabled', { hasText: 'Save' }).waitFor()
}, 60_000)

afterAll(async () => {
  expect(app?.errors() ?? []).toEqual([])
  await app?.close()
  await npm?.close()
  rmSync(fixtures, { recursive: true, force: true })
})

const shot = (name: string) =>
  process.env.BATON_SCREENSHOTS
    ? page.screenshot({ path: join(process.env.BATON_SCREENSHOTS, `${name}.png`) })
    : undefined
const board = () => page.getByTestId('extension-board')
const card = (id: string) => board().locator(`[data-card="${id}"]`)
const column = (id: string) => board().locator(`[data-column="${id}"]`)
const inColumn = (id: string) =>
  column(id)
    .locator('[data-card]')
    .evaluateAll((cards) => cards.map((one) => one.getAttribute('data-card')))
const issues = () => page.getByRole('button', { name: 'Issues', exact: true })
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

describe('an extension’s board in the packaged app', () => {
  it('says what the extension asks to do', async () => {
    let settings = page.getByRole('region', { name: 'Plugin options' })
    expect(
      await settings.getByRole('checkbox', { name: 'Plan first for extensions' }).isChecked(),
    ).toBe(true)
    await app.clickMenuItem('find-plugins')
    settings = page.getByRole('region', { name: 'Find plugins' })
    const field = settings.getByRole('textbox', { name: 'Package name' })
    await field.fill(NAME)
    await field.press('Enter')
    const dialog = page.getByRole('dialog')
    const asked = await dialog.getByRole('list', { name: 'Permissions' }).textContent()
    expect(asked).toMatch(/workspaces/i)
    expect(asked).not.toContain('workspaces:create')
    expect(asked).toContain('Look up text matching AB-\\d+ in the messages you send')
    await shot('board-install')
    await dialog.getByRole('button', { name: 'Install' }).click()
    await issues().waitFor()
  })

  it('is drawn by the app from what the extension gives', async () => {
    await issues().click()
    await card('AB-1').waitFor({ timeout: 15_000 })
    expect(await inColumn('todo')).toEqual(['AB-1', 'AB-2'])
    expect(await column('doing').getByTestId('column-count').textContent()).toBe('0 / 1')
    expect(await card('AB-1').textContent()).toContain('Fix the sign-in form')
    expect(await card('AB-1').textContent()).toContain('Sam')
    // The app's own markup: no frame.
    expect(await page.getByTestId('extension-frame').count()).toBe(0)
    await shot('board')
  })

  it('does nothing when the extension’s question is cancelled', async () => {
    await choose('AB-1', 'Fix the sign-in form', 'Start work')
    const dialog = page.getByRole('dialog', { name: 'Start AB-1' })
    await dialog.waitFor()
    expect(await dialog.textContent()).toContain(`Asked by the ${NAME} extension`)
    // It can't be confirmed with the message it needs left empty.
    expect(await dialog.getByRole('button', { name: 'Start' }).isDisabled()).toBe(true)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await workspaces()).toEqual([])
  })

  it('starts a workspace from a card', async () => {
    await choose('AB-1', 'Fix the sign-in form', 'Start work')
    const dialog = page.getByRole('dialog', { name: 'Start AB-1' })
    await dialog.getByRole('textbox', { name: 'First message' }).fill('Fix the sign-in form')
    await shot('board-dialog')
    await dialog.getByRole('button', { name: 'Start' }).click()
    await expect.poll(() => inColumn('doing'), { timeout: 20_000 }).toEqual(['AB-1'])
    await expect.poll(() => card('AB-1').getByTestId('card-workspace').textContent()).toBe('ab-1')
    // Heard through the app's events: the agent has a plan and waits for approval.
    await expect
      .poll(() => card('AB-1').textContent(), { timeout: 30_000 })
      .toContain('Agent waiting_for_user')
    const [workspace] = await workspaces()
    expect(workspace).toMatchObject({ name: 'ab-1', branch: 'work/AB-1', state: 'ready' })
    const ticket = join(workspace?.directoryPath ?? '', folder, 'ticket.md')
    expect(readFileSync(ticket, 'utf8')).toBe('# AB-1')
    await shot('board-linked')
  }, 60_000)

  it('moves cards', async () => {
    await choose('AB-2', 'Write the guide', 'Move to')
    await page.getByRole('menuitem', { name: 'Doing' }).click()
    await expect.poll(() => inColumn('doing')).toEqual(['AB-1', 'AB-2'])
    // Over its limit, which the count says.
    const count = column('doing').getByTestId('column-count')
    expect(await count.getAttribute('title')).toBe('More than its limit of 1')
    await card('AB-2').dragTo(column('todo'))
    await expect.poll(() => inColumn('todo')).toEqual(['AB-2'])
    await board().getByRole('button', { name: 'Refresh' }).click()
    await expect.poll(() => inColumn('todo')).toEqual(['AB-2'])
  })

  it('shows what a card holds when it’s clicked, and moves it from there', async () => {
    await card('AB-2')
      .getByRole('button', { name: /Write the guide/ })
      .first()
      .click()
    const details = page.getByTestId('card-details')
    await details.getByRole('heading', { name: 'Steps' }).waitFor()
    expect(await details.textContent()).toContain('Write about AB-2')
    expect(await details.textContent()).toContain('Alex')
    // The extension's raw HTML isn't drawn.
    expect(await details.locator('b').count()).toBe(0)
    expect(await details.getByRole('button', { name: 'Start work' }).isVisible()).toBe(true)
    await shot('board-card-details')
    await details.getByRole('combobox', { name: 'Column' }).selectOption('doing')
    await expect.poll(() => inColumn('doing')).toEqual(['AB-1', 'AB-2'])
    await details.getByRole('button', { name: 'Close' }).click()
    await details.waitFor({ state: 'detached' })
    await card('AB-2').dragTo(column('todo'))
    await expect.poll(() => inColumn('todo')).toEqual(['AB-2'])
  })

  it('opens the workspace in plan mode, saying who sent the message', async () => {
    await choose('AB-1', 'Fix the sign-in form', 'Show its workspace')
    const message = page.getByTestId('user-message').first()
    await message.waitFor()
    expect(await message.textContent()).toBe('Fix the sign-in form')
    expect(await page.getByTestId('message-sender').textContent()).toBe(
      `Sent by the ${NAME} extension`,
    )
    // Nothing is done before the user approves, and a reply would be planned too.
    const plan = page.locator('[data-testid="approval"][data-kind="plan"]')
    await plan.waitFor()
    const composer = page.getByTestId('composer')
    expect(await composer.getAttribute('data-plan-mode')).toBe('true')
    await shot('board-plan')
    await plan.focus()
    await page.keyboard.press('Meta+Shift+Enter')
    await expect.poll(() => plan.count()).toBe(0)
    await expect.poll(() => composer.getAttribute('data-plan-mode')).toBeNull()
    await expect
      .poll(() => page.getByTestId('transcript').getByTestId('turn-meta').count(), {
        timeout: 20_000,
      })
      .toBe(1)
  }, 60_000)

  it('mentions what the extension finds, picked after # or just typed', async () => {
    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.click()
    await composer.pressSequentially('Compare with #AB-2')
    const menu = page.getByRole('listbox', { name: 'Things to mention' })
    await menu.getByRole('option', { name: /Write the guide/ }).waitFor()
    await shot('board-mention')
    await composer.press('Enter')
    await menu.waitFor({ state: 'detached' })
    // A key typed in full is a mention too.
    await composer.pressSequentially('and AB-1')
    await composer.press('Enter')
    const sent = page.getByTestId('user-message').nth(1)
    await sent.waitFor({ timeout: 15_000 })
    expect(await sent.getByTestId('mention').textContent()).toBe('#AB-2')
    const [workspace] = await workspaces()
    for (const key of ['AB-2', 'AB-1']) {
      const file = join(workspace?.directoryPath ?? '', folder, `${key}.md`)
      expect(readFileSync(file, 'utf8')).toBe(`The details of ${key}`)
    }
    expect(await sent.textContent()).toBe('Compare with #AB-2 and AB-1')
    await shot('board-sent')
  }, 30_000)
})
