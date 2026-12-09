import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  AUTO_RENAME_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_SETTING,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import {
  freeBranchName,
  type GenerateText,
  nameAfterFirstMessage,
  namingPrompt,
  namingSystemPrompt,
  normaliseBranch,
  normaliseTicket,
  normaliseTitle,
  parseSuggestion,
  renderBranchTemplate,
} from './naming.ts'

describe('naming helpers', () => {
  it('reads the two lines, in any order and case', () => {
    expect(parseSuggestion('Title: Fix the login redirect\nbranch: fix-login-redirect\n')).toEqual({
      branch: 'fix-login-redirect',
      title: 'Fix the login redirect',
    })
    expect(parseSuggestion('Sure!')).toEqual({ branch: undefined, title: undefined })
  })

  it('makes safe branch names', () => {
    expect(normaliseBranch('Fix Login_Redirect!')).toBe('fix-login-redirect')
    expect(normaliseBranch('`café-menu`')).toBe('cafe-menu')
    expect(normaliseBranch("don't/../break HEAD~1")).toBe('dont-break-head-1')
    expect(normaliseBranch('???')).toBe('')
    expect(normaliseBranch('a '.repeat(40)).length).toBeLessThanOrEqual(50)
  })

  it('tidies titles', () => {
    expect(normaliseTitle('"Fix the  login\nredirect."')).toBe('Fix the login redirect')
    expect(normaliseTitle('x'.repeat(80))).toHaveLength(60)
  })

  it('fills a branch name template and drops what is missing', () => {
    const t = '{type}/{ticketId}-{description}'
    expect(
      renderBranchTemplate(t, { type: 'feat', ticketId: 'ABC-12', description: 'add-cart' }),
    ).toBe('feat/ABC-12-add-cart')
    expect(renderBranchTemplate(t, { type: 'feat', ticketId: '', description: 'add-cart' })).toBe(
      'feat/add-cart',
    )
    expect(renderBranchTemplate(t, { description: 'add-cart' })).toBe('add-cart')
    expect(normaliseTicket('none')).toBe('')
    expect(normaliseTicket(' abc_12 ')).toBe('abc-12')
  })

  it('asks for the template’s parts', () => {
    expect(namingSystemPrompt()).not.toContain('ticket:')
    const prompt = namingSystemPrompt(new Set(['type', 'ticketId', 'description']))
    expect(prompt).toContain('exactly 4 lines')
    expect(prompt).toContain('ticket:')
    expect(prompt).toContain('type:')
  })

  it('adds a suffix when a name is taken', () => {
    expect(freeBranchName('fix', new Set())).toBe('fix')
    expect(freeBranchName('fix', new Set(['fix', 'fix-2']))).toBe('fix-3')
  })

  it('puts the user’s preferences in the request', () => {
    expect(namingPrompt('  Add a cart ', 'Start with a ticket number')).toBe(
      'The message:\n<message>\nAdd a cart\n</message>\n\n' +
        "The developer's preferences for branch names:\nStart with a ticket number",
    )
  })
})

describe('naming after the first message', () => {
  const dir = fixtureDir()
  let db: Database
  let repo: NonNullable<ReturnType<Database['reads']['getRepo']>>
  let count = 0

  beforeAll(async () => {
    db = await openDatabase({
      path: dir.path('test.db'),
      migrationsFolder: join(import.meta.dirname, '../../drizzle'),
      workerPath: new URL('../db/worker.ts', import.meta.url),
    })
    const root = initRepo(dir.path('repo'))
    repo = await db.write('createRepo', { name: 'repo', rootPath: root })
  })
  afterAll(async () => {
    await db.close()
    dir.cleanup()
  })

  /** A workspace on its placeholder branch, in a real worktree. */
  async function workspace(prefix = '') {
    const name = `oak${++count}`
    const path = dir.path(`ws-${name}`)
    runGit(repo.rootPath, 'worktree', 'add', '--quiet', '-b', `${prefix}${name}`, path)
    const row = await db.write('createWorkspace', {
      repoId: repo.id,
      name,
      branch: `${prefix}${name}`,
      directoryPath: path,
    })
    const session = await db.write('createSession', { workspaceId: row.id, agentType: 'claude' })
    return { workspace: row, session }
  }
  const answer =
    (text: string, requests: Parameters<GenerateText>[0][] = []): GenerateText =>
    async (request) => {
      requests.push(request)
      return text
    }
  const name = async (
    context: Awaited<ReturnType<typeof workspace>>,
    generate: GenerateText,
    message = 'Fix the login redirect',
  ) => {
    await nameAfterFirstMessage({ db, message, generate, ...context })
    return {
      branch: db.reads.getWorkspace(context.workspace.id)?.branch,
      title: db.reads.getSession(context.session.id)?.title,
      checkedOut: runGit(context.workspace.directoryPath, 'branch', '--show-current'),
    }
  }

  it('renames the placeholder branch and titles the chat', async () => {
    const requests: Parameters<GenerateText>[0][] = []
    const ws = await workspace()
    expect(
      await name(ws, answer('branch: fix-login-redirect\ntitle: Fix login redirect', requests)),
    ).toEqual({
      branch: 'fix-login-redirect',
      title: 'Fix login redirect',
      checkedOut: 'fix-login-redirect',
    })
    expect(requests[0]?.cwd).toBe(ws.workspace.directoryPath)
    expect(requests[0]?.prompt).toContain('Fix the login redirect')
  })

  it('names the branch from a template, leaving out a missing ticket', async () => {
    await db.write('setSetting', {
      key: BRANCH_TEMPLATE_SETTING,
      value: '{type}/{ticketId}-{description}',
    })
    const withTicket = await workspace()
    expect(
      (
        await name(
          withTicket,
          answer('branch: add-cart\ntype: feat\nticket: ABC-12\ntitle: Add a cart'),
        )
      ).checkedOut,
    ).toBe('feat/ABC-12-add-cart')
    const without = await workspace()
    expect(
      (await name(without, answer('branch: fix-nav\ntype: fix\nticket: none\ntitle: Fix nav')))
        .checkedOut,
    ).toBe('fix/fix-nav')
    await db.write('setSetting', { key: BRANCH_TEMPLATE_SETTING, value: '' })
  })

  it('doesn’t rename a branch while git is mid-operation', async () => {
    const ws = await workspace()
    const folder = ws.workspace.directoryPath
    mkdirSync(join(runGit(folder, 'rev-parse', '--absolute-git-dir'), 'rebase-merge'))
    expect(await name(ws, answer('branch: mid-rebase\ntitle: Titled'))).toEqual({
      branch: ws.workspace.branch,
      title: 'Titled',
      checkedOut: ws.workspace.branch,
    })
  })

  it('gives a taken name a suffix, and keeps the branch prefix', async () => {
    runGit(repo.rootPath, 'branch', 'alex/add-cart')
    runGit(repo.rootPath, 'branch', 'alex/add-cart-2')
    const ws = await workspace('alex/')
    expect((await name(ws, answer('branch: add-cart\ntitle: Add a cart'))).checkedOut).toBe(
      'alex/add-cart-3',
    )
    // The same suggestion again, for another workspace.
    const next = await workspace('alex/')
    expect((await name(next, answer('branch: add-cart\ntitle: Add a cart'))).branch).toBe(
      'alex/add-cart-4',
    )
  })

  it('leaves a branch alone that isn’t the placeholder any more, but still titles the chat', async () => {
    const ws = await workspace()
    runGit(ws.workspace.directoryPath, 'checkout', '--quiet', '-b', 'my-own-name')
    const result = await name(ws, answer('branch: something-else\ntitle: Something else'))
    expect(result).toEqual({
      branch: ws.workspace.branch,
      title: 'Something else',
      checkedOut: 'my-own-name',
    })
  })

  it('follows the settings: renaming off, and the user’s preferences', async () => {
    await db.write('setSetting', { key: BRANCH_RENAME_PROMPT_SETTING, value: 'Use ticket ids' })
    const requests: Parameters<GenerateText>[0][] = []
    await name(await workspace(), answer('branch: x\ntitle: X', requests))
    expect(requests[0]?.prompt).toContain('Use ticket ids')

    await db.write('setSetting', { key: AUTO_RENAME_SETTING, value: false })
    const ws = await workspace()
    expect((await name(ws, answer('branch: renamed\ntitle: Titled'))).branch).toBe(
      ws.workspace.branch,
    )
    await db.write('setSetting', { key: AUTO_RENAME_SETTING, value: true })
  })

  it('keeps going when the model fails or answers nonsense', async () => {
    const ws = await workspace()
    const failing: GenerateText = async () => {
      throw new Error('offline')
    }
    expect(await name(ws, failing)).toMatchObject({ branch: ws.workspace.branch, title: null })
    expect(await name(ws, answer('I can’t help with that.'))).toMatchObject({
      branch: ws.workspace.branch,
      title: null,
    })
  })
})
