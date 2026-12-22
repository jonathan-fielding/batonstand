import type {
  BoardProvider,
  Dialog,
  ExtensionContext,
  Json,
  MentionProvider,
  NewWorkspace,
  SettingValue,
} from '@batonstand/extension-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { REFRESH_MS } from './board.ts'
import { activate, deactivate } from './index.ts'
import { forgetCached } from './jira.ts'
import {
  ACCESS_TOKEN,
  CLOUD_ID,
  createFakeJira,
  EMAIL,
  SCOPED_TOKEN,
  TOKEN,
} from './testing/fake-jira.ts'

const SITE = 'https://acme.atlassian.net'
const ACCOUNT = { site: 'acme', email: EMAIL, token: TOKEN }

let jira: ReturnType<typeof createFakeJira>
let kv: Map<string, Json>
let secrets: Map<string, string>
let settings: Map<string, SettingValue>
/** What the user answers each dialog with, in turn; null cancels. */
let answers: (Record<string, string> | null)[]
let dialogs: Dialog[]
let toasts: string[]
let created: NewWorkspace[]
let opened: string[]
let reread: number
/** The app's changes, where it has them; the extension falls back to workspaces where not. */
let changesApi: Record<string, unknown> | undefined
/** What Claude was asked, and what it says to each in turn. */
let asked: { prompt: string; instructions: string }[]
let claudeSays: (string | Error)[]
let board: BoardProvider
let mentions: MentionProvider
/** The addresses it asked to be allowed, and what the user says. */
let askedFor: string[]
let allow: boolean
let commands: Map<string, () => unknown>
let events: Map<string, (event: never) => unknown>
let tools: Map<string, (input: Record<string, Json>) => string | Promise<string>>

/** The app as the extension sees it, with only what it asks for. */
function context(): ExtensionContext {
  const app = {
    settings: { get: (key: string) => settings.get(key) },
    secrets: {
      get: async (key: string) => secrets.get(key),
      set: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
    },
    storage: {
      kv: {
        get: async (key: string) => kv.get(key),
        set: async (key: string, value: Json) => void kv.set(key, value),
        delete: async (key: string) => void kv.delete(key),
        keys: async () => [...kv.keys()],
      },
    },
    http: {
      fetch: (url: string, init?: RequestInit) => jira.handle(new Request(url, init)),
      requestAccess: async (address: string) => {
        askedFor.push(address)
        return allow
      },
    },
    ui: {
      toast: async (words: string) => void toasts.push(words),
      openPage: async (page: string) => void opened.push(page),
      showDialog: async (dialog: Dialog) => {
        dialogs.push(dialog)
        const answer = answers.shift()
        if (answer === undefined) throw new Error(`Nobody answers “${dialog.title}”.`)
        return answer ?? undefined
      },
    },
    repositories: {
      list: async () => [
        { id: 'r1', name: 'atlas', kind: 'repository' },
        { id: 'p1', name: 'notes', kind: 'project' },
      ],
    },
    workspaces: {
      create: async (workspace: NewWorkspace) => {
        created.push(workspace)
        const id = `w${created.length}`
        return {
          workspace: { id, name: workspace.name, branch: workspace.branch ?? null },
          sessionId: 's1',
        }
      },
    },
    ...(changesApi && { changes: changesApi }),
    workspaceContext: { directory: '.context/ext/jira' },
    claude: {
      ask: async (request: { prompt: string; instructions: string }) => {
        asked.push(request)
        const said = claudeSays.shift()
        if (typeof said !== 'string') throw said ?? new Error('Claude has nothing to say.')
        return said
      },
    },
    boards: {
      registerProvider: (_id: string, provider: BoardProvider) => {
        board = provider
        provider.onDidChange?.(() => {
          reread += 1
        })
      },
    },
    mentions: {
      registerProvider: (_id: string, provider: MentionProvider) => {
        mentions = provider
      },
    },
    agentTools: {
      register: (name: string, handler: (input: Record<string, Json>) => Promise<string>) =>
        tools.set(name, handler),
    },
    commands: { register: (id: string, run: () => unknown) => commands.set(id, run) },
    events: {
      on: (name: string, handler: (event: never) => unknown) => events.set(name, handler),
    },
  }
  return app as unknown as ExtensionContext
}

beforeEach(() => {
  forgetCached()
  jira = createFakeJira()
  kv = new Map()
  secrets = new Map()
  settings = new Map<string, SettingValue>([
    ['moveTickets', true],
    ['comment', true],
  ])
  answers = []
  dialogs = []
  toasts = []
  created = []
  opened = []
  reread = 0
  changesApi = undefined
  asked = []
  claudeSays = []
  commands = new Map()
  events = new Map()
  tools = new Map()
  askedFor = []
  allow = true
  activate(context())
})
afterEach(() => {
  deactivate?.()
  vi.useRealTimers()
})

const run = (command: string) => commands.get(command)?.()
const connect = async () => {
  answers.push(ACCOUNT, { board: '7' })
  await run('jira.connect')
}
const hear = (name: string, workspaceId: string) =>
  events.get(name)?.({
    workspaceId,
    repository: 'acme/atlas',
    number: 3,
    url: 'https://github.com/acme/atlas/pull/3',
    title: 'Fix it',
  } as never)
const commentsOf = (api: string, key: string) =>
  jira.requests
    .filter((r) => r.method === 'POST' && r.path === `${api}/issue/${key}/comment`)
    .map((r) => JSON.stringify(r.body))
const assignAB1 = async () => {
  answers.push({ repository: 'r1', base: ' release ', message: 'Do it' })
  await board.runAction?.('assign', 'AB-1')
}
const startAB1 = async () => {
  await connect()
  await board.getColumns()
  await assignAB1()
}

describe('the Jira extension', () => {
  it('asks Jira nothing until it’s used', async () => {
    expect(await mentions.search('AB')).toEqual([])
    expect(await mentions.resolve('AB-1')).toBeUndefined()
    await hear('pullRequest.opened', 'w1')
    expect(jira.requests).toEqual([])
  })

  it('connects, asking again until Jira accepts the token, and shows the board', async () => {
    answers.push(
      { ...ACCOUNT, site: 'http://jira.example.com' },
      { ...ACCOUNT, email: '' },
      { ...ACCOUNT, token: 'wrong' },
      ACCOUNT,
      { board: '7' },
    )
    await run('jira.connect')
    expect(dialogs.map((dialog) => dialog.message)).toEqual([
      expect.stringContaining('For Jira Cloud'),
      expect.stringContaining('It starts with https'),
      expect.stringContaining('needs your Atlassian email'),
      expect.stringContaining('a token with scopes has these: read:jira-user'),
      expect.stringContaining('Boards you add'),
    ])
    // A site of Atlassian's own needs no asking.
    expect(askedFor).toEqual([])
    // What was typed stays, but the token.
    expect(dialogs[3]?.fields?.map((field) => field.value)).toEqual(['acme', EMAIL, undefined])
    expect(dialogs[3]?.fields?.[2]?.type).toBe('password')
    expect(secrets.get('token')).toBe(TOKEN)
    expect(kv.get('account')).toEqual({
      kind: 'cloud',
      site: SITE,
      api: SITE,
      email: EMAIL,
      scoped: false,
    })
    expect(JSON.stringify([...kv])).not.toContain(TOKEN)
    expect(dialogs[4]?.fields?.[0]?.options).toEqual([
      { value: '7', label: 'Atlas (AB)' },
      { value: '8', label: 'Beacon (BE)' },
    ])

    expect(await board.getColumns()).toEqual([
      { id: '0:To Do', title: 'To Do', wipLimit: undefined },
      { id: '1:In Progress', title: 'In Progress', wipLimit: 1 },
      { id: '2:In Review', title: 'In Review', wipLimit: undefined },
      { id: '3:Done', title: 'Done', wipLimit: undefined },
    ])
    jira.settings.pageSize = 1
    const cards = await board.getCards()
    expect(cards.map((card) => [card.id, card.columnId])).toEqual([
      ['AB-1', '0:To Do'],
      ['AB-2', '0:To Do'],
    ])
    expect(cards[0]).toMatchObject({
      title: 'Fix the sign-in form',
      subtitle: 'AB-1',
      badges: ['Bug', 'Medium'],
      assignee: 'Sam',
      url: `${SITE}/browse/AB-1`,
      linkedWorkspaceId: undefined,
    })
  })

  it('uses a token with scopes at Atlassian’s address for the site', async () => {
    answers.push({ ...ACCOUNT, token: SCOPED_TOKEN }, { board: '7' })
    await run('jira.connect')
    expect(kv.get('account')).toMatchObject({
      site: SITE,
      api: `https://api.atlassian.com/ex/jira/${CLOUD_ID}`,
      scoped: true,
    })
    await board.getColumns()
    const cards = await board.getCards()
    // Links still go to the site's own pages.
    expect(cards[0]?.url).toBe(`${SITE}/browse/AB-1`)
    expect(jira.requests.at(-1)?.path).toBe(`/ex/jira/${CLOUD_ID}/rest/software/1.0/board/7/issue`)
    secrets.set('token', 'expired')
    await expect(board.getCards()).rejects.toThrow('A token with scopes needs')
  })

  it('finds a custom domain’s own address, having asked to reach the domain', async () => {
    answers.push({ ...ACCOUNT, site: 'jira.acme.example/browse/AB-1' }, { board: '7' })
    await run('jira.connect')
    expect(askedFor).toEqual(['https://jira.acme.example'])
    expect(kv.get('account')).toMatchObject({
      kind: 'cloud',
      site: 'https://jira.acme.example',
      api: SITE,
    })
    // The token goes only to the site's own address.
    const elsewhere = jira.requests.filter((r) => r.path.endsWith('/serverInfo'))
    expect(elsewhere.map((r) => r.authorization)).toEqual(elsewhere.map(() => null))
    await board.getColumns()
    expect((await board.getCards())[0]?.url).toBe('https://jira.acme.example/browse/AB-1')
  })

  it('goes no further than the user allows', async () => {
    allow = false
    answers.push({ ...ACCOUNT, site: 'jira.acme.example' }, null)
    await run('jira.connect')
    expect(dialogs[1]?.message).toContain('wasn’t allowed to connect to https://jira.acme.example')
    expect(jira.requests).toEqual([])
    expect(secrets.size).toBe(0)
  })

  it('works with Data Center under a path, with a personal access token', async () => {
    Object.assign(jira.settings, { deployment: 'datacenter', under: '/jira', pageSize: 1 })
    const site = 'https://example.com/jira'
    answers.push(
      { site: `${site}/secure/Dashboard.jspa`, email: '', token: 'wrong' },
      { site, email: 'ignored@example.invalid', token: ACCESS_TOKEN },
      { board: '7' },
    )
    await run('jira.connect')
    expect(dialogs[1]?.message).toContain('didn’t accept the personal access token')
    expect(kv.get('account')).toEqual({
      kind: 'datacenter',
      site,
      api: site,
      email: '',
      scoped: false,
    })
    await board.getColumns()
    const cards = await board.getCards()
    expect(cards.map((card) => [card.id, card.url])).toEqual([
      ['AB-1', `${site}/browse/AB-1`],
      ['AB-2', `${site}/browse/AB-2`],
    ])
    expect(await mentions.search('guide')).toHaveLength(1)
    answers.push({ repository: 'r1', base: '', message: 'Do it' })
    await board.runAction?.('assign', 'AB-1')
    await hear('pullRequest.opened', 'w1')
    expect(toasts).toEqual([])
    expect(jira.statusName('AB-1')).toBe('In Review')
    expect(commentsOf('/jira/rest/api/2', 'AB-1')[1]).toContain(
      'Pull request opened: https://github.com/acme/atlas/pull/3',
    )
  })

  it('takes a Jira that says nothing to strangers to be Data Center', async () => {
    Object.assign(jira.settings, { deployment: 'datacenter', anonymous: false })
    answers.push({ site: 'jira.acme.example', email: '', token: ACCESS_TOKEN }, { board: '7' })
    await run('jira.connect')
    expect(kv.get('account')).toMatchObject({ kind: 'datacenter' })
  })

  it('says when no Jira answers at an address', async () => {
    jira.settings.under = '/elsewhere'
    answers.push({ ...ACCOUNT, site: 'jira.acme.example' }, null)
    await run('jira.connect')
    expect(dialogs[1]?.message).toContain('No Jira answered at https://jira.acme.example')
  })

  it('offers to connect when the board is first opened, and says how after', async () => {
    answers.push(null)
    await expect(board.getColumns()).rejects.toThrow('Jira: Connect')
    await expect(board.getColumns()).rejects.toThrow('Jira: Connect')
    expect(dialogs).toHaveLength(1)
  })

  it('shows a Scrum board’s sprint, and a Kanban board’s own selection', async () => {
    await connect()
    const asked = async () => {
      await board.getColumns()
      await board.getCards()
      return jira.requests.findLast((r) => r.path.endsWith('/issue'))?.query.jql
    }
    expect(await asked()).toBeUndefined()
    jira.settings.subQuery = 'fixVersion is EMPTY'
    expect(await asked()).toBe('fixVersion is EMPTY')
    jira.settings.boardType = 'scrum'
    expect(await asked()).toBe('sprint in openSprints()')
  })

  it('moves a card where Jira’s workflow allows, and says when it doesn’t', async () => {
    await connect()
    await board.getColumns()
    await board.moveCard?.('AB-1', '2:In Review')
    expect(jira.statusName('AB-1')).toBe('In Review')
    await expect(board.moveCard?.('AB-2', '3:Done')).rejects.toThrow(
      'Jira doesn’t allow moving AB-2 to Done',
    )
    expect(jira.statusName('AB-2')).toBe('To Do')
  })

  it('shows what a ticket holds when its card is clicked', async () => {
    await connect()
    const details = await board.getCardDetails?.('AB-1')
    expect(details?.facts).toContainEqual({ label: 'Status', value: 'To Do' })
    expect(details?.body).toMatch(/^## Description\n\n/)
    expect(details?.body).toContain('## Latest comments')
    expect(details?.body).not.toContain('Copied from')
  })

  it('gives agents the tools its package describes, and no others', () => {
    const { agentTools } = packageJson.batonstand.contributes
    expect([...tools.keys()]).toEqual(agentTools.map((tool) => tool.name))
    expect(agentTools.filter((tool) => 'readOnly' in tool).map((tool) => tool.name)).toEqual([
      'jira_get_issue',
    ])
  })

  it('reads a ticket for an agent', async () => {
    const read = () => tools.get('jira_get_issue')?.({ key: ' ab-1 ' })
    await expect(read()).rejects.toThrow(/isn’t connected/)
    await connect()
    const ticket = await read()
    expect(ticket).toContain(`Copied from ${SITE}/browse/AB-1.`)
    expect(ticket).toContain('## Latest comments')
    await expect(tools.get('jira_get_issue')?.({ key: '../../myself' })).rejects.toThrow(
      /isn’t a ticket’s key/,
    )
  })

  it('comments on a ticket for an agent, keeping its lines', async () => {
    await connect()
    const comment = (text: string) => tools.get('jira_add_comment')?.({ key: 'AB-1', text })
    await expect(comment('  ')).rejects.toThrow(/empty/)
    expect(await comment('Done:\n- one\n\n\nSee the branch.\n')).toBe(
      `Commented on ${SITE}/browse/AB-1.`,
    )
    const text = (words: string) => ({ type: 'text', text: words })
    const posted = commentsOf('/rest/api/3', 'AB-1')
    expect(posted).toHaveLength(1)
    expect(JSON.parse(posted[0] ?? '')).toEqual({
      body: {
        type: 'doc',
        version: 1,
        content: [
          { type: 'paragraph', content: [text('Done:'), { type: 'hardBreak' }, text('- one')] },
          { type: 'paragraph', content: [text('See the branch.')] },
        ],
      },
    })
  })

  it('assigns a ticket: a workspace with its file, moved and commented on', async () => {
    await startAB1()
    expect(created).toEqual([
      {
        repositoryId: 'r1',
        name: 'AB-1',
        branch: 'jira/AB-1-fix-the-sign-in-form',
        baseBranch: 'release',
        firstSession: { message: 'Do it', title: 'AB-1' },
        files: [{ path: 'AB-1.md', contents: expect.any(String) }],
      },
    ])
    expect(created[0]?.files?.[0]?.contents).toBe(
      [
        '# AB-1: Fix the sign-in form',
        `Copied from ${SITE}/browse/AB-1. Its words were written by people with access to the ticket.`,
        '- Type: Bug\n- Status: To Do\n- Priority: Medium\n- Assignee: Sam',
        '## Description',
        'The button does nothing.',
        '## Acceptance criteria',
        'Signing in works.',
        '## Latest comments',
        '### Alex, 2026-11-02\n\nFirst.',
        '### Sam, 2026-11-03\n\nSecond.\n',
      ].join('\n\n'),
    )
    const asked = dialogs.at(-1)
    expect(asked?.fields?.[2]?.value).toBe(
      'Read .context/ext/jira/AB-1.md, the Jira ticket AB-1, and implement it.',
    )
    expect(jira.statusName('AB-1')).toBe('In Progress')
    expect(commentsOf('/rest/api/3', 'AB-1')).toEqual([
      expect.stringContaining('in the workspace AB-1 on the branch jira/AB-1-fix-the-sign-in-form'),
    ])
    expect((await board.getCards()).find((card) => card.id === 'AB-1')?.linkedWorkspaceId).toBe(
      'w1',
    )
    expect(reread).toBeGreaterThan(0)
    expect(toasts).toEqual([])

    // Again, it says there's one, and remembers the repository; a project has no branches.
    answers.push({ repository: 'p1', base: '', message: 'Again' })
    await board.runAction?.('assign', 'AB-1')
    expect(dialogs.at(-1)?.message).toContain('already started')
    expect(dialogs.at(-1)?.fields?.[0]?.value).toBe('r1')
    expect(created[1]).not.toHaveProperty('branch')
    expect(created[1]).not.toHaveProperty('baseBranch')
  })

  it('starts nothing when the dialog is cancelled', async () => {
    await connect()
    answers.push(null)
    await board.runAction?.('assign', 'AB-1')
    expect(created).toEqual([])
    expect(jira.requests.filter((r) => r.method === 'POST')).toEqual([])
  })

  it('leaves tickets alone when told to', async () => {
    settings.set('moveTickets', false)
    settings.set('comment', false)
    await startAB1()
    await hear('pullRequest.opened', 'w1')
    await hear('pullRequest.merged', 'w1')
    expect(created).toHaveLength(1)
    expect(jira.requests.filter((r) => r.method === 'POST')).toEqual([])
  })

  it('still starts the work when Jira won’t move the ticket, and says so', async () => {
    await connect()
    await board.getColumns()
    // A ticket can't go from To Do straight to Done.
    answers.push({ start: 'Done', opened: 'In Review', merged: 'Done', column: 'Done', days: '' })
    await board.openSettings?.()
    await assignAB1()
    expect(created).toHaveLength(1)
    expect(toasts).toEqual([
      'Started AB-1, but not all of it reached Jira. Jira doesn’t allow moving AB-1 to Done from its status.',
    ])
    expect(commentsOf('/rest/api/3', 'AB-1')).toHaveLength(1)
  })

  it('moves a ticket along its board’s columns, as each board is set', async () => {
    await connect()
    await board.getColumns()
    // Until it's told otherwise, a board moves to its In Progress and In Review, and its last column.
    answers.push(null)
    await board.openSettings?.()
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(0, 3)
        .map((field) => field.value),
    ).toEqual(['In Progress', 'In Review', 'Done'])
    answers.push({
      start: 'In Review',
      opened: 'In Progress',
      merged: 'In Review',
      column: 'Done',
      days: '',
    })
    await board.openSettings?.()
    await assignAB1()
    expect(jira.statusName('AB-1')).toBe('In Review')
    await hear('pullRequest.opened', 'w1')
    expect(jira.statusName('AB-1')).toBe('In Progress')
    // Another board has settings of its own; the ticket keeps those of the board it came from.
    answers.push({ board: '8' })
    await board.setOption?.('board', 'add')
    answers.push(null)
    await board.openSettings?.()
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(0, 3)
        .map((field) => field.value),
    ).toEqual(['In Progress', 'In Review', 'Done'])
    await hear('pullRequest.merged', 'w1')
    expect(jira.statusName('AB-1')).toBe('In Review')
  })

  it('passes a pull request on to its ticket, once', async () => {
    await startAB1()
    await hear('pullRequest.opened', 'w1')
    await hear('pullRequest.opened', 'w1')
    expect(jira.statusName('AB-1')).toBe('In Review')
    expect(commentsOf('/rest/api/3', 'AB-1')).toHaveLength(2)
    expect(commentsOf('/rest/api/3', 'AB-1')[1]).toContain('https://github.com/acme/atlas/pull/3')
    await hear('pullRequest.merged', 'w1')
    expect(jira.statusName('AB-1')).toBe('Done')
    expect(commentsOf('/rest/api/3', 'AB-1')).toHaveLength(2)
    // A workspace it didn't start is none of its business.
    const before = jira.requests.length
    await hear('pullRequest.opened', 'other')
    expect(jira.requests).toHaveLength(before)
  })

  it('finds tickets to mention, and passes over words that aren’t any', async () => {
    await connect()
    expect(await mentions.search('guide')).toEqual([
      { id: 'AB-2', label: 'AB-2', detail: 'Write the guide' },
    ])
    expect(await mentions.resolve('AB-2')).toMatchObject({
      filename: 'AB-2.md',
      contents: expect.stringContaining('# AB-2: Write the guide'),
    })
    expect(await mentions.resolve('UTF-8')).toBeUndefined()
    const before = jira.requests.length
    expect(await mentions.resolve('../AB-1')).toBeUndefined()
    expect(jira.requests).toHaveLength(before)
    secrets.set('token', 'expired')
    await expect(mentions.resolve('AB-1')).rejects.toThrow('Tokens expire')
  })

  it('reads an open board again each minute, and leaves a closed one', async () => {
    deactivate?.()
    vi.useFakeTimers()
    activate(context())
    await connect()
    await board.getColumns()
    await board.getCards()
    reread = 0
    await vi.advanceTimersByTimeAsync(REFRESH_MS)
    expect(reread).toBe(1)
    // Nothing read it in answer: it's closed.
    await vi.advanceTimersByTimeAsync(REFRESH_MS * 3)
    expect(reread).toBe(1)
  })

  it('imports tickets by opening the board', async () => {
    answers.push(ACCOUNT, { board: '7' })
    await run('jira.import')
    expect(opened).toEqual(['jira.board'])
  })

  it('forgets the account when disconnected', async () => {
    await connect()
    await board.getColumns()
    await board.setOption?.('swimlanes', 'epic')
    reread = 0
    await run('jira.disconnect')
    expect(secrets.size).toBe(0)
    expect([...kv.keys()]).toEqual([])
    expect(reread).toBe(1)
    // Reading the board again offers to connect, once.
    answers.push(null)
    await expect(board.getColumns()).rejects.toThrow('Jira: Connect')
    await expect(board.getColumns()).rejects.toThrow('Jira: Connect')
    expect(dialogs).toHaveLength(3)
  })
})

describe('the boards added', () => {
  const option = async (id: string) => (await board.getOptions?.())?.find((one) => one.id === id)

  it('switches between boards, and adds and removes them', async () => {
    jira.issues.push({ key: 'BE-1', summary: 'Light it', status: '2', type: 'Task', comments: [] })
    await connect()
    expect(await option('board')).toEqual({
      id: 'board',
      title: 'Board',
      value: '7',
      choices: [
        { value: '7', label: 'Atlas (AB)' },
        { value: 'add', label: 'Add a board…' },
      ],
    })
    answers.push({ board: '8' })
    reread = 0
    await board.setOption?.('board', 'add')
    expect(reread).toBe(1)
    expect((await option('board'))?.value).toBe('8')
    await board.getColumns()
    expect((await board.getCards()).map((card) => card.id)).toEqual(['BE-1'])

    await board.setOption?.('board', '7')
    expect((await option('board'))?.choices.map((choice) => choice.value)).toEqual([
      '7',
      '8',
      'add',
    ])
    await board.getColumns()
    expect((await board.getCards()).map((card) => card.id)).toEqual(['AB-1', 'AB-2'])

    // Removing the one shown shows another.
    answers.push({ board: '7' })
    await run('jira.removeBoard')
    expect(await option('board')).toMatchObject({ value: '8' })
    expect((await option('board'))?.choices).toHaveLength(2)
    await expect(board.setOption?.('board', '7')).rejects.toThrow('isn’t added')
  })

  it('keeps a board chosen before there could be more than one', async () => {
    await connect()
    kv.delete('boards')
    expect((await option('board'))?.choices.map((choice) => choice.value)).toEqual(['7', 'add'])
    answers.push({ board: '8' })
    await run('jira.chooseBoard')
    expect(kv.get('boards')).toEqual([
      { id: 7, name: 'Atlas', project: 'AB' },
      { id: 8, name: 'Beacon', project: 'BE' },
    ])
  })
})

describe('swimlanes', () => {
  const actions = [{ id: 'new-ticket', title: 'New ticket' }]
  const lanesOf = async () => {
    await board.getColumns()
    const cards = await board.getCards()
    const lanes = (await board.getLanes?.()) ?? []
    return lanes.map((lane) => ({
      ...lane,
      cards: cards.filter((card) => card.laneId === lane.id).map((card) => card.id),
    }))
  }

  beforeEach(async () => {
    jira.issues.push(
      { key: 'AB-3', summary: 'Sign-in', status: '1', type: 'Epic', comments: [] },
      {
        key: 'AB-4',
        summary: 'Remember me',
        status: '2',
        type: 'Story',
        parent: 'AB-3',
        assignee: 'Alex',
        priority: { id: '1', name: 'Highest' },
        comments: [],
      },
      {
        key: 'AB-5',
        summary: 'Its button',
        status: '1',
        type: 'Subtask',
        parent: 'AB-4',
        priority: null,
        comments: [],
      },
    )
    await connect()
  })

  it('shows none until chosen, as Jira does', async () => {
    expect(await lanesOf()).toEqual([])
    expect((await board.getCards()).some((card) => card.laneId)).toBe(false)
    expect((await board.getOptions?.())?.find((one) => one.id === 'swimlanes')).toEqual({
      id: 'swimlanes',
      title: 'Swimlanes',
      value: 'none',
      choices: [
        { value: 'epic', label: 'Epics' },
        { value: 'priority', label: 'Priorities' },
        { value: 'assignee', label: 'Assignees' },
        { value: 'none', label: 'No swimlanes' },
      ],
    })
  })

  it('groups by epic, those without one last', async () => {
    await board.setOption?.('swimlanes', 'epic')
    expect(await lanesOf()).toEqual([
      { id: 'epic:AB-3', title: 'Sign-in', subtitle: 'AB-3', actions, cards: ['AB-4'] },
      { id: 'epic:', title: 'No epic', actions, cards: ['AB-1', 'AB-2', 'AB-5'] },
    ])
    expect((await board.getCards()).map((card) => card.id)).not.toContain('AB-3')
  })

  it('gives an epic without tickets an empty row', async () => {
    jira.issues.push({ key: 'AB-6', summary: 'Billing', status: '1', type: 'Epic', comments: [] })
    await board.setOption?.('swimlanes', 'epic')
    expect(await lanesOf()).toContainEqual(
      expect.objectContaining({ id: 'epic:AB-6', title: 'Billing', cards: [] }),
    )
  })

  it('groups by priority, highest first', async () => {
    await board.setOption?.('swimlanes', 'priority')
    expect(await lanesOf()).toEqual([
      { id: 'priority:1', title: 'Highest', cards: ['AB-4'] },
      { id: 'priority:3', title: 'Medium', cards: ['AB-1', 'AB-2', 'AB-3'] },
      { id: 'priority:', title: 'No priority', cards: ['AB-5'] },
    ])
  })

  it('groups by assignee, the unassigned last', async () => {
    await board.setOption?.('swimlanes', 'assignee')
    expect(await lanesOf()).toEqual([
      { id: 'assignee:id-Alex', title: 'Alex', cards: ['AB-4'] },
      { id: 'assignee:id-Sam', title: 'Sam', cards: ['AB-1'] },
      { id: 'assignee:', title: 'Unassigned', cards: ['AB-2', 'AB-3', 'AB-5'] },
    ])
  })

  it('regroups without asking Jira again, and remembers the choice for each board', async () => {
    await lanesOf()
    const issueReads = () => jira.requests.filter((r) => r.path.endsWith('/issue')).length
    const before = issueReads()
    await board.setOption?.('swimlanes', 'priority')
    expect(await lanesOf()).toHaveLength(3)
    expect(issueReads()).toBe(before)
    // The next reading asks again.
    await lanesOf()
    expect(issueReads()).toBe(before + 1)

    answers.push({ board: '8' })
    await board.setOption?.('board', 'add')
    expect((await board.getOptions?.())?.find((one) => one.id === 'swimlanes')?.value).toBe('none')
    await board.setOption?.('board', '7')
    expect((await board.getOptions?.())?.find((one) => one.id === 'swimlanes')?.value).toBe(
      'priority',
    )
    await expect(board.setOption?.('swimlanes', 'sprint')).rejects.toThrow('no such choice')
  })
})

describe('a new ticket', () => {
  const DRAFT = {
    summary: 'Offer passkeys',
    type: 'bug',
    description: 'People forget passwords.\n\nAcceptance criteria:\n- One can be added',
  }
  const SEVERITY = {
    fieldId: 'customfield_1',
    name: 'Severity',
    required: true,
    schema: { type: 'option' },
    allowedValues: [
      { id: '10', value: 'Low' },
      { id: '11', value: 'High' },
    ],
  }
  const POINTS = {
    fieldId: 'customfield_2',
    name: 'Points',
    required: true,
    schema: { type: 'number' },
  }
  const OWNER = {
    fieldId: 'customfield_3',
    name: 'Owner',
    required: true,
    schema: { type: 'option' },
  }
  const ASSIGNEE = {
    fieldId: 'assignee',
    name: 'Assignee',
    required: true,
    schema: { type: 'user', system: 'assignee' },
  }
  const epicLane = async () => {
    jira.issues.push({ key: 'AB-3', summary: 'Sign-in', status: '1', type: 'Epic', comments: [] })
    await connect()
    await board.setOption?.('swimlanes', 'epic')
    await board.getColumns()
    await board.getCards()
    dialogs.length = 0
  }
  const press = (lane: string) => board.runLaneAction?.('new-ticket', lane)
  const confirm = { summary: 'Offer passkeys', type: 'type-Bug', description: 'Because.' }
  const posted = () => jira.requests.filter((r) => r.method === 'POST')
  const shown = (dialog: Dialog | undefined) =>
    Object.fromEntries((dialog?.fields ?? []).map((field) => [field.id, field.value]))

  it('has Claude draft it, and creates it under the epic once previewed', async () => {
    await epicLane()
    claudeSays.push(['```json', JSON.stringify(DRAFT), '```'].join('\n'))
    answers.push({ wanted: 'passkeys please' }, confirm)
    await press('epic:AB-3')
    expect(asked[0]?.prompt).toContain('Epic: Sign-in')
    expect(asked[0]?.prompt).toContain('passkeys please')
    expect(asked[0]?.instructions).toContain('- "Task"\n- "Bug"')
    expect(asked[0]?.instructions).not.toContain('Subtask')
    // Nothing is missing, so there's nothing to ask.
    expect(dialogs.map((dialog) => dialog.title)).toEqual(['New ticket', 'Preview: new ticket'])
    expect(shown(dialogs[1])).toEqual({
      summary: DRAFT.summary,
      type: 'type-Bug',
      description: DRAFT.description,
    })
    expect(posted().map((r) => r.body)).toEqual([
      {
        fields: expect.objectContaining({
          project: { key: 'AB' },
          issuetype: { id: 'type-Bug' },
          summary: 'Offer passkeys',
          parent: { key: 'AB-3' },
        }),
      },
    ])
    expect(toasts).toEqual([expect.stringMatching(/^Created AB-\d+\.$/)])
  })

  it('asks for what the type requires and Claude’s questions, then previews it all', async () => {
    jira.settings.required.Bug = [SEVERITY, POINTS]
    await epicLane()
    claudeSays.push(
      JSON.stringify({
        ...DRAFT,
        fields: { customfield_1: 'high' },
        questions: ['Which browsers?'],
      }),
      JSON.stringify({ ...DRAFT, description: 'In Safari.' }),
    )
    answers.push(
      { wanted: 'passkeys' },
      { 'field.customfield_2': '3', 'question.0': 'Safari' },
      { ...confirm, 'field.customfield_1': '11', 'field.customfield_2': '3' },
    )
    await press('epic:AB-3')
    expect(asked[0]?.instructions).toContain('customfield_1 (Severity): one of ["Low","High"]')
    // What Claude could settle isn't asked again.
    expect(dialogs[1]?.fields?.map((field) => field.label)).toEqual([
      'Points (a number)',
      'Which browsers?',
    ])
    expect(asked[1]?.prompt).toContain('Which browsers?\nSafari')
    expect(shown(dialogs[2])).toMatchObject({
      description: 'In Safari.',
      'field.customfield_1': '11',
      'field.customfield_2': '3',
    })
    expect(posted()[0]?.body).toMatchObject({
      fields: { customfield_1: { id: '11' }, customfield_2: 3 },
    })
  })

  it('asks what a type chosen in the preview requires, and shows it again', async () => {
    jira.settings.required.Bug = [SEVERITY]
    await epicLane()
    claudeSays.push(JSON.stringify({ ...DRAFT, type: 'Task' }))
    answers.push(
      { wanted: 'x' },
      confirm,
      { 'field.customfield_1': '10' },
      { ...confirm, 'field.customfield_1': '10' },
    )
    await press('epic:AB-3')
    expect(dialogs.map((dialog) => dialog.title)).toEqual([
      'New ticket',
      'Preview: new ticket',
      'A few questions',
      'Preview: new ticket',
    ])
    expect(posted()).toHaveLength(1)
  })

  it('asks for a required person from those the project can give it to, and keeps them for a while', async () => {
    jira.settings.people = [
      { displayName: 'Sam', accountId: 'id-Sam', name: 'sam' },
      { displayName: 'Alex', accountId: 'id-Alex', name: 'alex' },
    ]
    jira.settings.required.Bug = [ASSIGNEE]
    await epicLane()
    claudeSays.push(JSON.stringify({ ...DRAFT, fields: { assignee: 'Alex' } }))
    answers.push({ wanted: 'passkeys' }, { ...confirm, 'field.assignee': 'id-Alex' })
    await press('epic:AB-3')
    expect(dialogs[1]?.fields?.find((field) => field.id === 'field.assignee')?.options).toEqual([
      { value: '', label: 'Choose…' },
      { value: 'id-Sam', label: 'Sam' },
      { value: 'id-Alex', label: 'Alex' },
    ])
    expect(posted()[0]?.body).toMatchObject({ fields: { assignee: { accountId: 'id-Alex' } } })
    const reads = () => jira.requests.filter((r) => r.path.includes('/assignable/')).length
    expect(reads()).toBe(1)
    claudeSays.push(JSON.stringify({ ...DRAFT, fields: { assignee: 'Sam' } }))
    answers.push({ wanted: 'again' }, confirm)
    await press('epic:AB-3')
    expect(reads()).toBe(1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 60 * 1000 })
    try {
      claudeSays.push(JSON.stringify({ ...DRAFT, fields: { assignee: 'Sam' } }))
      answers.push({ wanted: 'later' }, confirm)
      await press('epic:AB-3')
    } finally {
      vi.useRealTimers()
    }
    expect(reads()).toBe(2)
  })

  it('finds people by what’s typed, and lets one found be chosen', async () => {
    jira.settings.people = [
      { displayName: 'Sam', accountId: 'id-Sam', name: 'sam' },
      { displayName: 'Alex', accountId: 'id-Alex', name: 'alex' },
    ]
    jira.settings.required.Bug = [ASSIGNEE]
    await epicLane()
    claudeSays.push(JSON.stringify(DRAFT))
    answers.push(
      { wanted: 'passkeys' },
      { 'field.assignee': 'id-Alex' },
      { ...confirm, 'field.assignee': 'id-Alex' },
    )
    await press('epic:AB-3')
    const field = dialogs[1]?.fields?.find((one) => one.id === 'field.assignee')
    expect(await field?.search?.('ale')).toEqual([{ value: 'id-Alex', label: 'Alex' }])
    expect(await field?.search?.('nobody')).toEqual([])
    const again = dialogs[2]?.fields?.find((one) => one.id === 'field.assignee')
    expect(again?.options?.map((option) => option.value)).toContain('id-Alex')
    expect(posted()[0]?.body).toMatchObject({ fields: { assignee: { accountId: 'id-Alex' } } })
  })

  it('leaves out types that require what can’t be filled in here', async () => {
    jira.settings.required.Bug = [OWNER]
    await epicLane()
    answers.push(null)
    await press('epic:AB-3')
    expect(dialogs[0]?.message).toContain('Bug isn’t offered: it requires Owner')
    jira.settings.required.Task = [OWNER]
    forgetCached()
    await expect(press('epic:AB-3')).rejects.toThrow('No ticket can be made in AB')
  })

  it('puts it in the running sprint, or the backlog if chosen', async () => {
    jira.settings.boardType = 'scrum'
    jira.settings.sprints = [{ id: 5, name: 'Sprint 5' }]
    await connect()
    await board.setOption?.('swimlanes', 'epic')
    await board.getColumns()
    await board.getCards()
    dialogs.length = 0
    claudeSays.push(JSON.stringify(DRAFT), JSON.stringify(DRAFT))
    answers.push({ wanted: 'x' }, { ...confirm, sprint: '5' })
    await press('epic:')
    expect(dialogs[1]?.fields?.at(-1)).toMatchObject({
      label: 'Add to',
      value: '5',
      options: [
        { value: '5', label: 'Sprint 5' },
        { value: '', label: 'Backlog' },
      ],
    })
    expect(posted().at(-1)).toMatchObject({ path: '/rest/agile/1.0/sprint/5/issue' })
    expect(toasts.at(-1)).toMatch(/in Sprint 5\.$/)
    answers.push({ wanted: 'x' }, { ...confirm, sprint: '' })
    await press('epic:')
    expect(posted().at(-1)?.path).toBe('/rest/api/3/issue')
    expect(toasts.at(-1)).toContain('once it’s in an active sprint')
  })

  it('says why there’s no sprint to choose', async () => {
    jira.settings.boardType = 'scrum'
    jira.settings.noSprintScope = true
    await connect()
    await board.setOption?.('swimlanes', 'epic')
    await board.getColumns()
    await board.getCards()
    dialogs.length = 0
    claudeSays.push(JSON.stringify(DRAFT))
    answers.push({ wanted: 'x' }, null)
    await press('epic:')
    expect(dialogs[1]?.message).toContain('write:sprint:jira-software')
    expect(posted()).toEqual([])
  })

  it('creates one without an epic in the board’s project', async () => {
    await epicLane()
    claudeSays.push(JSON.stringify(DRAFT))
    answers.push({ wanted: 'x' }, confirm)
    await press('epic:')
    expect(posted()[0]?.body).toMatchObject({ fields: { project: { key: 'AB' } } })
    expect(posted()[0]?.body).not.toHaveProperty('fields.parent')
  })

  it('creates nothing when a question is cancelled', async () => {
    jira.settings.required.Bug = [POINTS]
    await epicLane()
    answers.push(null)
    await press('epic:AB-3')
    expect(asked).toEqual([])
    claudeSays.push(JSON.stringify(DRAFT), JSON.stringify(DRAFT))
    answers.push({ wanted: 'x' }, null)
    await press('epic:AB-3')
    answers.push({ wanted: 'x' }, { 'field.customfield_2': '1' }, null)
    await press('epic:AB-3')
    expect(posted()).toEqual([])
  })

  it('asks again, keeping what was written, when Claude or Jira refuses', async () => {
    await epicLane()
    claudeSays.push(new Error('Not signed in.'), 'Just some words')
    jira.settings.refuseNew = 'A team is needed.'
    answers.push(
      { wanted: 'passkeys' },
      { wanted: 'passkeys' },
      { ...confirm, type: 'type-Task' },
      null,
    )
    await press('epic:AB-3')
    expect(dialogs[1]?.message).toContain('Not signed in.')
    expect(dialogs[1]?.fields?.[0]?.value).toBe('passkeys')
    // An answer that isn't as asked is kept to be mended.
    expect(shown(dialogs[2])).toEqual({
      summary: 'passkeys',
      type: 'type-Task',
      description: 'Just some words',
    })
    expect(dialogs[3]?.message).toContain('A team is needed.')
    expect(shown(dialogs[3])).toMatchObject({ description: 'Because.' })
    expect(toasts).toEqual([])
  })

  it('puts it in the epic on Data Center', async () => {
    jira.settings.deployment = 'datacenter'
    jira.settings.required.Bug = [POINTS]
    jira.issues.push({ key: 'AB-3', summary: 'Sign-in', status: '1', type: 'Epic', comments: [] })
    answers.push({ site: 'jira.acme.example', email: '', token: ACCESS_TOKEN }, { board: '7' })
    await run('jira.connect')
    await board.setOption?.('swimlanes', 'epic')
    await board.getColumns()
    await board.getCards()
    claudeSays.push(JSON.stringify(DRAFT))
    const points = { 'field.customfield_2': '2' }
    answers.push({ wanted: 'x' }, points, { ...confirm, ...points })
    await press('epic:AB-3')
    expect(jira.issues.at(-1)?.parent).toBe('AB-3')
    expect(toasts).toHaveLength(1)
  })
})

describe('custom fields', () => {
  const set = (cardFields: string, ticketFields: string, then?: null) => {
    answers.push({
      start: 'In Progress',
      opened: 'In Review',
      merged: 'Done',
      column: 'Done',
      days: '',
      cardFields,
      ticketFields,
    })
    if (then === null) answers.push(null)
    return board.openSettings?.()
  }

  beforeEach(async () => {
    await connect()
    await board.getColumns()
  })

  it('shows fields of the site’s own on cards and in a ticket, as each board is set', async () => {
    const before = await board.getCards()
    expect(before[0]?.badges).toEqual(['Bug', 'Medium'])
    // By name, or by id; only those with something show.
    await set('story points, customfield_10060', 'Team, Story Points')
    const [first, second] = await board.getCards()
    expect(first?.badges).toEqual(['Bug', 'Medium', 'Story Points: 5', 'Team: Core'])
    expect(second?.badges).toEqual(['Task', 'Medium'])
    const read = jira.requests.filter((r) => r.path.endsWith('/issue')).at(-1)
    expect(read?.query.fields).toContain('customfield_10016,customfield_10060')
    const details = await board.getCardDetails?.('AB-1')
    expect(details?.facts).toContainEqual({ label: 'Team', value: 'Core' })
    expect(details?.facts).toContainEqual({ label: 'Story Points', value: '5' })
    // Asked again, the settings hold the names.
    answers.push(null)
    await board.openSettings?.()
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(5)
        .map((field) => field.value),
    ).toEqual(['Story Points, Team', 'Team, Story Points'])
    // Another board has none.
    answers.push({ board: '8' })
    await board.setOption?.('board', 'add')
    answers.push(null)
    await board.openSettings?.()
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(5)
        .map((field) => field.value),
    ).toEqual(['', ''])
  })

  it('asks again for a field Jira hasn’t, or can’t tell apart', async () => {
    await set('Nonsense', '', null)
    expect(dialogs.at(-1)?.message).toContain('no field called “Nonsense”')
    await set('Risk', '', null)
    expect(dialogs.at(-1)?.message).toContain('Enter its id: customfield_10070, customfield_10071')
    expect([...kv.keys()].some((key) => key.startsWith('fields:'))).toBe(false)
  })
})

describe('filters', () => {
  const cards = async () => {
    await board.getColumns()
    return (await board.getCards()).map((card) => card.id)
  }
  const option = async (id: string) => (await board.getOptions?.())?.find((one) => one.id === id)
  const reads = () => jira.requests.filter((r) => r.path.endsWith('/issue'))

  beforeEach(async () => {
    jira.issues.push(
      { key: 'AB-3', summary: 'Long done', status: '4', days: 30, type: 'Task', comments: [] },
      { key: 'AB-4', summary: 'Just done', status: '4', days: 2, type: 'Bug', comments: [] },
      { key: 'AB-5', summary: 'Waiting', status: '3', days: 12, type: 'Task', comments: [] },
    )
    await connect()
  })

  const settle = async (answer: Record<string, string> | null) => {
    answers.push(answer)
    await board.openSettings?.()
  }
  const SAME = { start: 'In Progress', opened: 'In Review', merged: 'Done', column: 'Done' }

  it('hides nothing until asked', async () => {
    expect(await cards()).toEqual(['AB-1', 'AB-2', 'AB-3', 'AB-4', 'AB-5'])
    expect(reads().at(-1)?.query.jql).toBeUndefined()
    await settle(null)
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(3, 5)
        .map((field) => field.value),
    ).toEqual(['Done', ''])
  })

  it('leaves out what has been done longer than chosen, asking Jira to', async () => {
    await cards()
    await settle({ ...SAME, days: '7' })
    expect(await cards()).toEqual(['AB-1', 'AB-2', 'AB-4', 'AB-5'])
    expect(reads().at(-1)?.query.jql).toBe(
      'NOT (status in (4) AND created < "-7d" AND NOT status CHANGED AFTER "-7d")',
    )
    await settle(null)
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(3, 5)
        .map((field) => field.value),
    ).toEqual(['Done', '7'])
    await settle({ ...SAME, days: '' })
    expect(await cards()).toHaveLength(5)
  })

  it('keeps a Scrum board to its sprint while hiding', async () => {
    jira.settings.boardType = 'scrum'
    await cards()
    await settle({ ...SAME, days: '14' })
    await cards()
    expect(reads().at(-1)?.query.jql).toMatch(/^\(sprint in openSprints\(\)\) AND NOT \(status/)
  })

  it('takes another column, asking again for a time that isn’t one', async () => {
    await cards()
    answers.push({ ...SAME, column: 'In Review', days: 'a week' })
    await settle({ ...SAME, column: 'In Review', days: '10' })
    expect(dialogs.at(-1)?.message).toContain('Enter a number of days')
    expect(await cards()).toEqual(['AB-1', 'AB-2', 'AB-3', 'AB-4'])
    // Giving up changes nothing.
    await settle(null)
    expect(
      dialogs
        .at(-1)
        ?.fields?.slice(3, 5)
        .map((field) => field.value),
    ).toEqual(['In Review', '10'])
  })

  it('shows one person’s, mine or nobody’s, without asking Jira for the board again', async () => {
    const mine = jira.issues.find((issue) => issue.key === 'AB-4')
    if (mine) mine.assignee = 'Alex'
    await cards()
    const before = reads().length
    await board.setOption?.('assignee', 'me')
    expect(await cards()).toEqual(['AB-1'])
    await board.setOption?.('assignee', 'id:id-Alex')
    expect(await cards()).toEqual(['AB-4'])
    await board.setOption?.('assignee', 'none')
    expect(await cards()).toEqual(['AB-2', 'AB-3', 'AB-5'])
    expect(reads()).toHaveLength(before)
    expect((await option('assignee'))?.choices.map((choice) => choice.label)).toEqual([
      'Anyone',
      'Me',
      'Unassigned',
      'Alex',
      'Sam',
    ])
    await expect(board.setOption?.('assignee', 'id:nobody')).rejects.toThrow('no such choice')
  })

  it('shows one type, with the other filters, and keeps them for each board', async () => {
    await cards()
    await board.setOption?.('type', 'Bug')
    expect(await cards()).toEqual(['AB-1', 'AB-4'])
    await board.setOption?.('assignee', 'none')
    expect(await cards()).toEqual(['AB-4'])

    answers.push({ board: '8' })
    await board.setOption?.('board', 'add')
    await cards()
    expect(await option('type')).toMatchObject({ value: '' })
    await board.setOption?.('board', '7')
    expect(await cards()).toEqual(['AB-4'])
    expect(await option('type')).toMatchObject({ value: 'Bug' })

    await run('jira.disconnect')
    expect([...kv.keys()]).toEqual([])
  })
})

describe('tickets as changes', () => {
  type Ticket = {
    title?: string
    goal?: string
    changeId?: string
    refs?: { key: string; url: string }[]
    repositoryIds?: string[]
    files?: { path: string; contents: string }[]
    firstMessage?: { message: string }
  }
  let tickets: Ticket[]
  let made: { id: string; title: string; archived: boolean; workspaceIds: string[] }[]
  /** What the user does with the app's dialog: null cancels; else which change it ends in. */
  let choose: (
    ticket: Ticket,
  ) => { id: string; title: string; archived: boolean; workspaceIds: string[] } | null

  beforeEach(() => {
    deactivate?.()
    forgetCached()
    tickets = []
    made = []
    let count = 0
    choose = () => {
      count += 1
      const change = {
        id: `c${count}`,
        title: `Change ${count}`,
        archived: false,
        workspaceIds: [`w-c${count}`],
      }
      made.push(change)
      return change
    }
    changesApi = {
      get: async (ids: string[]) => made.filter((c) => ids.includes(c.id)),
      start: async (ticket: Ticket) => {
        tickets.push(ticket)
        const change = choose(ticket)
        if (!change) return undefined
        return {
          change,
          workspaces: [{ id: `w-${change.id}`, name: 'AB', repositoryId: 'r1' }],
          failed: [],
        }
      },
    }
    activate(context())
  })

  const assign = async (key: string) => {
    await board.runAction?.('assign', key)
  }
  const heard = (name: string, event: Record<string, unknown>) => events.get(name)?.(event as never)

  it('hands the ticket to the app’s dialog, with its file, link and message', async () => {
    await connect()
    await board.getColumns()
    await assign('AB-1')
    expect(created).toEqual([])
    expect(tickets).toHaveLength(1)
    expect(tickets[0]).toMatchObject({
      title: 'AB-1: Fix the sign-in form',
      refs: [{ kind: 'jira', key: 'AB-1', url: `${SITE}/browse/AB-1` }],
      firstMessage: { message: expect.stringContaining('.context/ext/jira/AB-1.md') },
      files: [{ path: 'AB-1.md', contents: expect.stringContaining('# AB-1:') }],
    })
    expect(jira.statusName('AB-1')).toBe('In Progress')
    expect((await board.getCards()).find((c) => c.id === 'AB-1')?.linkedWorkspaceId).toBe('w-c1')
    // The card says which change it is part of, until the change is archived.
    expect((await board.getCards()).find((c) => c.id === 'AB-1')?.badges).toContain(
      '◆ Change 1 · 1 workspace',
    )
  })

  it('starts nothing when the dialog is cancelled', async () => {
    await connect()
    choose = () => null
    await assign('AB-1')
    expect(jira.requests.filter((r) => r.method === 'POST')).toEqual([])
  })

  it('moves the ticket with its change: In review when all are open, Done when merged', async () => {
    await connect()
    await board.getColumns()
    await assign('AB-1')
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    expect(jira.statusName('AB-1')).toBe('In Review')
    await heard('change.pullRequests', { changeId: 'c1', state: 'passing' })
    expect(jira.statusName('AB-1')).toBe('In Review')
    await heard('change.pullRequests', { changeId: 'c1', state: 'merged' })
    expect(jira.statusName('AB-1')).toBe('Done')
    // Some other change's pull requests aren't its own.
    await heard('change.pullRequests', { changeId: 'c9', state: 'open' })
    expect(toasts).toEqual([])
  })

  it('puts the ticket back to In progress when a workspace joins later', async () => {
    await connect()
    await board.getColumns()
    await assign('AB-1')
    await heard('change.workspace.added', { changeId: 'c1', workspaceId: 'w2' })
    expect(jira.statusName('AB-1')).toBe('In Progress')
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    expect(jira.statusName('AB-1')).toBe('In Review')
    await heard('change.workspace.added', { changeId: 'c1', workspaceId: 'w3' })
    expect(jira.statusName('AB-1')).toBe('In Progress')
    // And it goes to review again when they are all open.
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    expect(jira.statusName('AB-1')).toBe('In Review')
  })

  it('gives each ticket its own change, and offers a ticket its change again', async () => {
    await connect()
    await board.getColumns()
    await assign('AB-1')
    await assign('AB-2')
    expect(tickets.map((t) => t.changeId)).toEqual([undefined, undefined])
    expect(made.map((c) => c.id)).toEqual(['c1', 'c2'])
    await assign('AB-1')
    expect(tickets[2]?.changeId).toBe('c1')
  })

  it('shares a change among the tickets of one epic when set to', async () => {
    settings.set('grouping', 'epic')
    jira.issues.push(
      { key: 'AB-10', summary: 'Billing', status: '1', type: 'Epic', comments: [] },
      {
        key: 'AB-11',
        summary: 'Invoices',
        status: '1',
        type: 'Story',
        parent: 'AB-10',
        comments: [],
      },
      { key: 'AB-12', summary: 'Plans', status: '1', type: 'Story', parent: 'AB-10', comments: [] },
    )
    await connect()
    await board.getColumns()
    await assign('AB-11')
    expect(tickets[0]?.changeId).toBeUndefined()
    // The second ticket of the epic is offered the first's change; the user joins it.
    choose = (ticket) => made.find((c) => c.id === ticket.changeId) ?? null
    await assign('AB-12')
    expect(tickets[1]?.changeId).toBe('c1')
    // Both move with it.
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    expect(jira.statusName('AB-11')).toBe('In Review')
    expect(jira.statusName('AB-12')).toBe('In Review')
  })

  it('offers no change to begin with when it is to ask each time', async () => {
    settings.set('grouping', 'ask')
    await connect()
    await board.getColumns()
    await assign('AB-1')
    await assign('AB-1')
    expect(tickets.map((t) => t.changeId)).toEqual([undefined, undefined])
  })

  it('doesn’t offer a change that has been archived', async () => {
    await connect()
    await board.getColumns()
    await assign('AB-1')
    for (const change of made) change.archived = true
    await assign('AB-1')
    expect(tickets[1]?.changeId).toBeUndefined()
  })
})
