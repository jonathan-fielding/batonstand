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
import { NEW_TOKEN_URL } from './connection.ts'
import { parseReference } from './github.ts'
import { activate, deactivate } from './index.ts'
import { APP_TOKEN, createFakeGitHub, TOKEN } from './testing/fake-github.ts'
import { remoteName } from './work.ts'

let github: ReturnType<typeof createFakeGitHub>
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
let board: BoardProvider
let mentions: MentionProvider
let commands: Map<string, () => unknown>
let events: Map<string, (event: never) => unknown>
let tools: Map<string, (input: Record<string, Json>) => string | Promise<string>>
/** Whether Batonstand is signed in to GitHub, which it lends the extension. */
let appSignedIn: boolean
/** How Batonstand signs in: its GitHub App, the GitHub CLI, or a token. */
let appSource: 'app' | 'gh' | 'token'
/** What Claude was asked, and what it says to each in turn. */
let asked: { prompt: string; instructions: string }[]
let claudeSays: (string | Error)[]

const NEW_ISSUE = { id: 'new-issue', title: 'New issue' }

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
    http: { fetch: (url: string, init?: RequestInit) => github.handle(new Request(url, init)) },
    // As the app answers: signed in with a token the extension never sees.
    github: {
      user: async () => (appSignedIn ? { login: 'sam', source: appSource } : undefined),
      graphql: async (query: string, variables: Record<string, Json>) => {
        if (!appSignedIn) throw new Error('Batonstand isn’t signed in to GitHub.')
        const response = await github.handle(
          new Request('https://api.github.com/graphql', {
            method: 'POST',
            headers: { authorization: `bearer ${APP_TOKEN}` },
            body: JSON.stringify({ query, variables }),
          }),
        )
        return response.json()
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
        { id: 'r0', name: 'other', kind: 'repository', remoteUrl: null },
        {
          id: 'r1',
          name: 'atlas',
          kind: 'repository',
          remoteUrl: 'git@github.com:Acme/atlas.git',
        },
        { id: 'p1', name: 'notes', kind: 'project', remoteUrl: null },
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
    workspaceContext: { directory: '.context/ext/github' },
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
  github = createFakeGitHub()
  kv = new Map()
  secrets = new Map()
  settings = new Map<string, SettingValue>([
    ['moveItems', true],
    ['comment', true],
  ])
  appSignedIn = true
  appSource = 'gh'
  answers = []
  dialogs = []
  toasts = []
  created = []
  opened = []
  reread = 0
  changesApi = undefined
  commands = new Map()
  events = new Map()
  tools = new Map()
  asked = []
  claudeSays = []
  activate(context())
})
afterEach(() => {
  deactivate?.()
  vi.useRealTimers()
})

const run = (command: string) => commands.get(command)?.()
/** With Batonstand's own sign-in: only the project is asked. */
const connect = async () => {
  answers.push({ project: 'PVT_roadmap' })
  await run('github.connect')
}
/** With a token of the extension's own, Batonstand not being signed in. */
const connectWithToken = async () => {
  appSignedIn = false
  answers.push({ token: TOKEN }, { project: 'PVT_roadmap' })
  await run('github.connect')
}
const hear = (name: string, workspaceId: string) =>
  events.get(name)?.({
    workspaceId,
    repository: 'acme/atlas',
    number: 7,
    url: 'https://github.com/acme/atlas/pull/7',
    title: 'Fix it',
  } as never)
const cardsOf = async () => {
  await board.getColumns()
  return board.getCards()
}
const startIssue = async () => {
  await connect()
  await board.getColumns()
  answers.push({ repository: 'r1', base: ' release ', message: 'Do it' })
  await board.runAction?.('assign', 'PVTI_1')
}

describe('the GitHub Projects extension', () => {
  it('asks GitHub nothing until it’s used', async () => {
    expect(await mentions.search('sign')).toEqual([])
    expect(await mentions.resolve('acme/atlas#1')).toBeUndefined()
    await hear('pullRequest.opened', 'w1')
    expect(github.requests).toEqual([])
  })

  it('uses Batonstand’s GitHub sign-in without asking for a token', async () => {
    await connect()
    expect(dialogs.map((dialog) => dialog.title)).toEqual(['Add a GitHub project'])
    expect(secrets.size).toBe(0)
    expect(kv.get('auth')).toBe('app')
    expect(github.requests.map((r) => r.authorization)).toEqual(
      github.requests.map(() => `bearer ${APP_TOKEN}`),
    )
    expect(dialogs[0]?.fields?.[0]?.options?.at(-1)).toEqual({
      value: 'token',
      label: 'Use a token of its own…',
    })
    expect((await cardsOf()).map((card) => card.id)).toHaveLength(4)
  })

  it('through Batonstand’s GitHub App, explains GitHub’s limit and asks for a token', async () => {
    appSource = 'app'
    answers.push({ token: 'wrong' }, { token: TOKEN }, { project: 'PVT_roadmap' })
    await run('github.connect')
    const [first, again] = dialogs
    expect(first?.title).toBe('GitHub Projects needs a token')
    expect(first?.message).toContain('That’s GitHub’s limit, not Batonstand’s')
    expect(first?.message).toContain(NEW_TOKEN_URL)
    expect(first?.message).toContain('Or leave it empty')
    expect(first?.fields?.[0]).toMatchObject({
      type: 'password',
      label: 'Personal access token (optional)',
    })
    // What went wrong comes first, and the reason stays.
    expect(again?.message).toMatch(/^GitHub didn’t accept the token[\s\S]*GitHub’s limit/)
    expect(secrets.get('token')).toBe(TOKEN)
    expect(kv.get('auth')).toBe('token')
    // A token of its own offers no token instead.
    expect(dialogs[2]?.fields?.[0]?.options?.map((one) => one.value)).not.toContain('token')
    expect(await board.getColumns()).toHaveLength(5)
  })

  it('through Batonstand’s GitHub App, can do without a token, for organisations’ projects', async () => {
    appSource = 'app'
    answers.push({ token: '' }, { project: 'PVT_roadmap' })
    await run('github.connect')
    expect(kv.get('auth')).toBe('app')
    expect(secrets.size).toBe(0)
    expect(dialogs[1]?.fields?.[0]?.options?.at(-1)?.value).toBe('token')
  })

  it('asks for a token when GitHub won’t let Batonstand’s GitHub App reach projects', async () => {
    appSource = 'app'
    github.settings.appReachesProjects = false
    answers.push({ token: '' }, { token: TOKEN }, { project: 'PVT_roadmap' })
    await run('github.connect')
    expect(dialogs[1]?.title).toBe('GitHub Projects needs a token')
    expect(dialogs[1]?.message).toMatch(
      /^GitHub didn’t let Batonstand’s GitHub App see your projects \(it said “Resource not accessible by integration”\)\.\n\nWhy a token\?/,
    )
    expect(dialogs[1]?.message).toContain('GitHub’s limit, not Batonstand’s')
    expect(kv.get('auth')).toBe('token')
    expect(await board.getColumns()).toHaveLength(5)
  })

  it('without Batonstand’s sign-in to use, asks for it, or for a token, and shows the board', async () => {
    appSignedIn = false
    answers.push(
      { token: ' ' },
      { token: 'wrong' },
      { token: ` ${TOKEN} ` },
      {
        project: 'PVT_roadmap',
      },
    )
    await run('github.connect')
    expect(dialogs.map((dialog) => dialog.message)).toEqual([
      expect.stringContaining('to access your organisations’ projects'),
      expect.stringContaining('isn’t signed in to GitHub yet'),
      expect.stringContaining('didn’t accept the token'),
      expect.stringContaining('Projects you add'),
    ])
    expect(dialogs[0]?.message).toContain('(project, repo, read:org)')
    expect(dialogs[0]?.fields?.[0]?.type).toBe('password')
    expect(secrets.get('token')).toBe(TOKEN)
    expect(kv.get('login')).toBe('sam')
    expect(JSON.stringify([...kv])).not.toContain(TOKEN)
    // Closed projects aren't offered; another can be found by its address.
    expect(dialogs[3]?.fields?.[0]?.options).toEqual([
      { value: 'PVT_personal', label: 'Personal (sam)' },
      { value: 'PVT_roadmap', label: 'Roadmap (acme)' },
      { value: 'address', label: 'Another, by its address…' },
    ])

    expect(await board.getColumns()).toEqual([
      { id: 'none', title: 'No Status' },
      { id: 'todo', title: 'Todo' },
      { id: 'doing', title: 'In Progress' },
      { id: 'review', title: 'In Review' },
      { id: 'done', title: 'Done' },
    ])
    github.settings.pageSize = 2
    const cards = await board.getCards()
    // The archived item isn't shown.
    expect(cards.map((card) => [card.id, card.columnId])).toEqual([
      ['PVTI_1', 'todo'],
      ['PVTI_2', 'none'],
      ['PVTI_3', 'review'],
      ['PVTI_4', 'todo'],
    ])
    expect(cards[0]).toEqual({
      id: 'PVTI_1',
      columnId: 'todo',
      title: 'Fix the sign-in form',
      subtitle: '#1 · acme/atlas',
      badges: ['Issue', 'bug'],
      assignee: 'Sam Lee',
      url: 'https://github.com/acme/atlas/issues/1',
      linkedWorkspaceId: undefined,
    })
    expect(cards[1]?.badges).toEqual(['Issue', 'Closed'])
    expect(cards[2]?.badges).toEqual(['Pull request'])
    expect(cards[3]).toMatchObject({ title: 'Plan the launch', subtitle: 'Draft issue' })
    expect(cards[3]?.url).toBeUndefined()
  })

  it('says when the token is refused later', async () => {
    await connectWithToken()
    secrets.set('token', 'expired')
    await expect(cardsOf()).rejects.toThrow('run “GitHub Projects: Connect”')
  })

  it('asks to connect when the board is first opened, and only once', async () => {
    answers.push(null)
    await expect(board.getColumns()).rejects.toThrow('No GitHub project yet')
    await expect(board.getColumns()).rejects.toThrow('No GitHub project yet')
    expect(dialogs).toHaveLength(1)
  })

  it('adds a project by its address, switches between them, and removes one', async () => {
    await connect()
    answers.push(
      { project: 'address' },
      { address: 'github.com/acme/atlas' },
      { address: 'https://github.com/orgs/beacon/projects/8' },
      { address: 'https://github.com/orgs/beacon/projects/9/views/1' },
    )
    await run('github.chooseProject')
    expect(dialogs.slice(-3).map((dialog) => dialog.message)).toEqual([
      'Give the project’s address, as your browser shows it.',
      expect.stringContaining('That isn’t a project’s address'),
      expect.stringContaining('no such project'),
    ])
    // What was typed stays.
    expect(dialogs.at(-1)?.fields?.[0]?.value).toBe('https://github.com/orgs/beacon/projects/8')
    expect(kv.get('project')).toMatchObject({
      id: 'PVT_public',
      title: 'Open source',
      owner: 'beacon',
    })
    expect(reread).toBeGreaterThan(0)

    const options = await board.getOptions?.()
    // A project with one single select field offers no other to make columns of.
    expect(options?.[0]).toEqual({
      id: 'project',
      title: 'Project',
      value: 'PVT_public',
      choices: [
        { value: 'PVT_roadmap', label: 'Roadmap (acme)' },
        { value: 'PVT_public', label: 'Open source (beacon)' },
        { value: 'add', label: 'Add a project…' },
        { value: 'new', label: 'New issue…' },
        { value: 'statuses', label: 'Statuses items move to…' },
      ],
    })
    await board.setOption?.('project', 'PVT_roadmap')
    expect(kv.get('project')).toMatchObject({ id: 'PVT_roadmap' })

    answers.push({ project: 'PVT_roadmap' })
    await run('github.removeProject')
    expect(kv.get('projects')).toEqual([expect.objectContaining({ id: 'PVT_public' })])
    expect(kv.get('project')).toMatchObject({ id: 'PVT_public' })
  })

  it('moves a card by setting its status, or clearing it', async () => {
    await connect()
    await cardsOf()
    await board.moveCard?.('PVTI_1', 'doing')
    expect(github.statusOf('PVTI_1')).toBe('In Progress')
    await board.moveCard?.('PVTI_1', 'none')
    expect(github.statusOf('PVTI_1')).toBeUndefined()
    await expect(board.moveCard?.('PVTI_1', 'gone')).rejects.toThrow('The project has changed')
  })

  it('makes columns of another single select field, chosen from the Project menu', async () => {
    await connect()
    await cardsOf()
    // No more menus than the app shows, five.
    const options = (await board.getOptions?.()) ?? []
    expect(options.map((one) => one.id)).toEqual([
      'project',
      'swimlanes',
      'assignee',
      'kind',
      'closed',
    ])
    answers.push({ field: 'F_priority' })
    await board.setOption?.('project', 'columns')
    const asked = dialogs.at(-1)
    expect(asked?.title).toBe('Columns of Roadmap')
    expect(asked?.fields?.[0]?.value).toBe('F_status')
    expect(asked?.fields?.[0]?.options).toEqual([
      { value: 'F_status', label: 'Status' },
      { value: 'F_priority', label: 'Priority' },
    ])
    expect((await board.getColumns()).map((column) => column.title)).toEqual([
      'No Priority',
      'High',
      'Low',
    ])
    const cards = await board.getCards()
    expect(cards.map((card) => [card.id, card.columnId])).toEqual([
      ['PVTI_1', 'high'],
      ['PVTI_2', 'none'],
      ['PVTI_3', 'low'],
      ['PVTI_4', 'none'],
    ])
    // Priority isn't offered as swimlanes now, and Status is.
    const lanes = (await board.getOptions?.())?.find((one) => one.id === 'swimlanes')
    expect(lanes?.choices.map((one) => one.label)).toContain('Status')
    expect(lanes?.choices.map((one) => one.label)).not.toContain('Priority')
  })

  it('groups cards into swimlanes, and each project remembers how', async () => {
    await connect()
    await cardsOf()
    const options = await board.getOptions?.()
    expect(options?.find((one) => one.id === 'swimlanes')?.choices).toEqual([
      { value: 'assignee', label: 'Assignees' },
      { value: 'repository', label: 'Repositories' },
      { value: 'milestone', label: 'Milestones' },
      { value: 'field:F_priority', label: 'Priority' },
      { value: 'field:F_sprint', label: 'Sprint' },
      { value: 'none', label: 'No swimlanes' },
    ])
    const asked = github.requests.length
    await board.setOption?.('swimlanes', 'field:F_priority')
    let cards = await board.getCards()
    // Only the lanes changed: GitHub isn't asked again.
    expect(github.requests.length).toBe(asked)
    expect(await board.getLanes?.()).toEqual([
      { id: 'field:F_priority:high', title: 'High', actions: [NEW_ISSUE] },
      { id: 'field:F_priority:low', title: 'Low', actions: [NEW_ISSUE] },
      { id: 'field:F_priority:', title: 'No Priority', actions: [NEW_ISSUE] },
    ])
    expect(cards.map((card) => [card.id, card.laneId])).toEqual([
      ['PVTI_1', 'field:F_priority:high'],
      ['PVTI_2', 'field:F_priority:'],
      ['PVTI_3', 'field:F_priority:low'],
      ['PVTI_4', 'field:F_priority:'],
    ])

    await board.setOption?.('swimlanes', 'field:F_sprint')
    await board.getCards()
    expect((await board.getLanes?.())?.map((lane) => lane.title)).toEqual(['Sprint 1', 'No Sprint'])

    await board.setOption?.('swimlanes', 'repository')
    await board.getCards()
    expect((await board.getLanes?.())?.map((lane) => lane.title)).toEqual([
      'acme/atlas',
      'acme/beacon',
      'Drafts',
    ])

    await board.setOption?.('swimlanes', 'assignee')
    cards = await board.getCards()
    expect((await board.getLanes?.())?.map((lane) => lane.title)).toEqual([
      'Alex Kim',
      'Sam Lee',
      'Unassigned',
    ])
    expect(kv.get('swimlanes:PVT_roadmap')).toBe('assignee')
    await expect(board.setOption?.('swimlanes', 'field:F_status')).rejects.toThrow('no such choice')
  })

  it('filters cards by assignee, kind and when they were closed', async () => {
    await connect()
    await cardsOf()
    const ids = async () => (await board.getCards()).map((card) => card.id)
    const options = await board.getOptions?.()
    expect(options?.find((one) => one.id === 'assignee')?.choices).toEqual([
      { value: '', label: 'Anyone' },
      { value: 'me', label: 'Me' },
      { value: 'none', label: 'Unassigned' },
      { value: 'alex', label: 'Alex Kim' },
      { value: 'sam', label: 'Sam Lee' },
    ])
    await board.setOption?.('assignee', 'me')
    expect(await ids()).toEqual(['PVTI_1'])
    await board.setOption?.('assignee', 'none')
    expect(await ids()).toEqual(['PVTI_3', 'PVTI_4'])
    await board.setOption?.('assignee', '')

    await board.setOption?.('kind', 'DraftIssue')
    expect(await ids()).toEqual(['PVTI_4'])
    await board.setOption?.('kind', '')

    // Closed 10 days ago.
    await board.setOption?.('closed', '14')
    expect(await ids()).toContain('PVTI_2')
    await board.setOption?.('closed', '7')
    expect(await ids()).not.toContain('PVTI_2')
    await board.setOption?.('closed', '0')
    expect(await ids()).toEqual(['PVTI_1', 'PVTI_3', 'PVTI_4'])
    expect(kv.get('filters:PVT_roadmap')).toEqual({ closed: 0 })
    await expect(board.setOption?.('kind', 'Epic')).rejects.toThrow('no such choice')
  })

  it('assigns an issue to Claude, and moves it along as its pull request goes', async () => {
    await startIssue()
    const [dialog] = dialogs.slice(-1)
    expect(dialog?.title).toBe('Assign acme/atlas#1 to Claude')
    // The repository the issue is in, found by its remote.
    expect(dialog?.fields?.[0]?.value).toBe('r1')
    expect(dialog?.fields?.[2]?.value).toBe(
      'Read .context/ext/github/atlas-1.md, the GitHub issue acme/atlas#1, and implement it. When you open its pull request, write “Closes acme/atlas#1” in the description.',
    )
    expect(created).toHaveLength(1)
    const [workspace] = created
    expect(workspace).toMatchObject({
      repositoryId: 'r1',
      name: 'issue-1',
      branch: 'issue/1-fix-the-sign-in-form',
      baseBranch: 'release',
      firstSession: { message: 'Do it', title: 'acme/atlas#1' },
    })
    const file = workspace?.files?.[0]
    expect(file?.path).toBe('atlas-1.md')
    expect(file?.contents).toContain('# acme/atlas#1: Fix the sign-in form')
    expect(file?.contents).toContain('- Labels: bug')
    expect(file?.contents).toContain('- Milestone: v1')
    expect(file?.contents).toContain('- [ ] Signing in works.')
    expect(file?.contents).toMatch(/### alex, 2026-11-02\n\nFirst\.[\s\S]*### sam, 2026-11-03/)

    expect(github.statusOf('PVTI_1')).toBe('In Progress')
    expect(github.comments).toEqual([
      {
        subject: 'I_1',
        body: 'Work started in Batonstand, in the workspace issue-1 on the branch `issue/1-fix-the-sign-in-form`.',
      },
    ])
    expect(toasts).toEqual([])
    expect((await board.getCards()).find((card) => card.id === 'PVTI_1')?.linkedWorkspaceId).toBe(
      'w1',
    )

    await hear('pullRequest.opened', 'w1')
    await hear('pullRequest.opened', 'w1')
    expect(github.statusOf('PVTI_1')).toBe('In Review')
    expect(github.comments.slice(1)).toEqual([
      { subject: 'I_1', body: 'Pull request opened: https://github.com/acme/atlas/pull/7' },
    ])
    await hear('pullRequest.merged', 'w1')
    expect(github.statusOf('PVTI_1')).toBe('Done')
    expect(github.comments).toHaveLength(2)
    // Another workspace's pull request isn't this item's.
    await hear('pullRequest.opened', 'w9')
    expect(github.statusOf('PVTI_1')).toBe('Done')
  })

  it('leaves items and issues alone when the settings say so', async () => {
    settings.set('moveItems', false)
    settings.set('comment', false)
    await startIssue()
    await hear('pullRequest.opened', 'w1')
    expect(github.statusOf('PVTI_1')).toBe('Todo')
    expect(github.comments).toEqual([])
  })

  it('moves items to the statuses chosen for the project, from its own', async () => {
    await connect()
    await board.getColumns()
    answers.push({
      repository: 'r1',
      base: '',
      message: 'Do it',
      'move.start': 'todo',
      'move.review': '',
      'move.done': 'done',
    })
    await board.runAction?.('assign', 'PVTI_1')
    const asked = dialogs.at(-1)
    expect(asked?.message).toContain('where Roadmap’s items move')
    // The project's own statuses, guessed from their names until chosen.
    const moves = asked?.fields?.filter((field) => field.id.startsWith('move.'))
    expect(moves?.map((field) => [field.id, field.value])).toEqual([
      ['move.start', 'doing'],
      ['move.review', 'review'],
      ['move.done', 'done'],
    ])
    expect(moves?.[0]?.options?.map((option) => option.label)).toEqual([
      'Leave it where it is',
      'Todo',
      'In Progress',
      'In Review',
      'Done',
    ])
    expect(kv.get('workflow:PVT_roadmap')).toEqual({
      moves: { start: 'todo', review: '', done: 'done' },
    })
    await board.moveCard?.('PVTI_1', 'doing')
    await hear('pullRequest.opened', 'w1')
    // Left where it was.
    expect(github.statusOf('PVTI_1')).toBe('In Progress')
    await hear('pullRequest.merged', 'w1')
    expect(github.statusOf('PVTI_1')).toBe('Done')
    expect(toasts).toEqual([])

    // Asked only the first time in a project.
    answers.push({ repository: 'r1', base: '', message: 'Do it' })
    await board.runAction?.('assign', 'PVTI_4')
    expect(dialogs.at(-1)?.fields?.some((field) => field.id.startsWith('move.'))).toBe(false)
    expect(github.statusOf('PVTI_4')).toBe('Todo')

    // And changed from the Project menu.
    answers.push({ 'move.start': 'review', 'move.review': 'review', 'move.done': '' })
    await board.setOption?.('project', 'statuses')
    expect(dialogs.at(-1)?.title).toBe('Statuses in Roadmap')
    expect(kv.get('workflow:PVT_roadmap')).toEqual({
      moves: { start: 'review', review: 'review', done: '' },
    })
  })

  it('guesses nothing for a field whose choices name no stage', async () => {
    await connect()
    await board.getColumns()
    answers.push({ field: 'F_priority' })
    await board.setOption?.('project', 'columns')
    answers.push({ repository: 'r1', base: '', message: 'Do it' })
    await board.runAction?.('assign', 'PVTI_1')
    const moves = dialogs.at(-1)?.fields?.filter((field) => field.id.startsWith('move.'))
    expect(moves?.map((field) => field.value)).toEqual(['', '', ''])
    await hear('pullRequest.opened', 'w1')
    expect(github.items[0]?.values).toMatchObject({ F_status: 'todo', F_priority: 'high' })
  })

  it('assigns a draft, which has no issue to comment on', async () => {
    await connect()
    await board.getColumns()
    answers.push({ repository: 'p1', base: 'ignored', message: 'Go' })
    await board.runAction?.('assign', 'PVTI_4')
    expect(dialogs.at(-1)?.title).toBe('Assign a draft to Claude')
    expect(created[0]).toEqual({
      repositoryId: 'p1',
      name: 'draft-plan-the-launch',
      firstSession: { message: 'Go', title: 'Plan the launch' },
      files: [
        {
          path: 'draft-plan-the-launch.md',
          contents: expect.stringContaining('A draft issue in the GitHub project Roadmap'),
        },
      ],
    })
    expect(created[0]?.files?.[0]?.contents).toContain('Dates and who.')
    expect(github.statusOf('PVTI_4')).toBe('In Progress')
    expect(github.comments).toEqual([])
  })

  it('shows what an issue or a draft holds when its card is clicked', async () => {
    await connect()
    const issue = await board.getCardDetails?.('PVTI_1')
    expect(issue?.facts).toContainEqual({ label: 'Kind', value: 'Issue' })
    expect(issue?.body).toMatch(/^## Description\n\n/)
    expect(issue?.body).not.toContain('Copied from')
    const draft = await board.getCardDetails?.('PVTI_4')
    expect(draft?.facts).toContainEqual({ label: 'Kind', value: 'Draft issue' })
    expect(draft?.body).toContain('Dates and who.')
  })

  it('doesn’t assign a pull request', async () => {
    await connect()
    await board.getColumns()
    await expect(board.runAction?.('assign', 'PVTI_3')).rejects.toThrow('That’s a pull request')
    expect(created).toEqual([])
  })

  it('finds issues after #, among the projects’ owners, and reads one named', async () => {
    await connect()
    expect(await mentions.search('sign')).toEqual([
      { id: 'acme/atlas#1', label: 'acme/atlas#1', detail: 'Fix the sign-in form' },
    ])
    expect(github.requests.at(-1)?.variables.query).toBe('sign user:acme sort:updated-desc')
    expect(await mentions.resolve('acme/atlas#1')).toEqual({
      filename: 'atlas-1.md',
      contents: expect.stringContaining('The button does nothing.'),
    })
    // Text that only looked like an issue.
    expect(await mentions.resolve('acme/atlas#99')).toBeUndefined()
    expect(await mentions.resolve('nobody/nothing#1')).toBeUndefined()
  })

  it('gives agents tools to read an issue and comment on it', async () => {
    await expect(tools.get('github_get_issue')?.({ issue: 'acme/atlas#1' })).rejects.toThrow(
      'isn’t connected',
    )
    await connect()
    expect(
      await tools.get('github_get_issue')?.({ issue: 'https://github.com/acme/beacon/pull/3' }),
    ).toContain('- Kind: Pull request')
    await expect(tools.get('github_get_issue')?.({ issue: 'atlas#1' })).rejects.toThrow(
      'owner/name#123',
    )
    expect(
      await tools.get('github_add_comment')?.({ issue: 'acme/atlas#1', text: ' Looks good. ' }),
    ).toBe('Commented on https://github.com/acme/atlas/issues/1.')
    expect(github.comments).toEqual([{ subject: 'I_1', body: 'Looks good.' }])
    await expect(
      tools.get('github_add_comment')?.({ issue: 'acme/atlas#1', text: ' ' }),
    ).rejects.toThrow('empty')
  })

  it('reads the board again while it’s open', async () => {
    vi.useFakeTimers()
    deactivate?.()
    activate(context())
    await connect()
    const before = reread
    await cardsOf()
    vi.advanceTimersByTime(REFRESH_MS)
    expect(reread).toBe(before + 1)
    vi.advanceTimersByTime(REFRESH_MS * 2)
    // Not read since: it's been closed.
    expect(reread).toBe(before + 1)
  })

  it('opens the board from the command palette', async () => {
    answers.push({ project: 'PVT_roadmap' })
    await run('github.open')
    expect(opened).toEqual(['github.project'])
  })

  it('forgets the token and projects when disconnected', async () => {
    await connect()
    await board.setOption?.('kind', 'Issue')
    await run('github.disconnect')
    expect(secrets.size).toBe(0)
    expect([...kv.keys()]).toEqual([])
  })

  it('creates an issue from a lane, drafted by Claude, where the lane and status put it', async () => {
    await connect()
    await cardsOf()
    await board.setOption?.('swimlanes', 'field:F_priority')
    await board.getCards()
    answers.push(
      { wanted: 'People can’t reset their password', repository: 'acme/atlas' },
      { 'question.0': 'The sign-in page' },
      { title: ' Fix password reset ', body: 'Edited.', labels: 'bug', status: 'doing' },
    )
    claudeSays.push(
      JSON.stringify({
        title: 'Password reset',
        body: 'Draft.',
        labels: ['BUG', 'made-up'],
        questions: ['Which page?'],
      }),
      `Here: ${JSON.stringify({ title: 'Fix password reset', body: 'Better.', labels: ['bug'] })}`,
    )
    await board.runLaneAction?.('new-issue', 'field:F_priority:high')
    expect(dialogs.slice(-3).map((dialog) => dialog.title)).toEqual([
      'New issue',
      'A few questions',
      'Preview: new issue',
    ])
    expect(dialogs.at(-3)?.message).toContain('In Roadmap. In the lane High.')
    // The repositories of the project's items, and of Batonstand's.
    expect(dialogs.at(-3)?.fields?.[1]?.options).toEqual([
      { value: 'acme/atlas', label: 'acme/atlas' },
      { value: 'acme/beacon', label: 'acme/beacon' },
      { value: 'draft', label: 'A draft, in the project only' },
    ])
    expect(asked[0]?.instructions).toContain('Labels: ["bug","documentation"]')
    expect(asked[0]?.prompt).toContain('Lane on the board: High')
    expect(asked[1]?.prompt).toContain('Which page?\nThe sign-in page')
    const preview = dialogs.at(-1)?.fields ?? []
    expect(preview.map((field) => [field.id, field.value])).toEqual([
      ['title', 'Fix password reset'],
      ['body', 'Better.'],
      ['labels', 'bug'],
      ['status', 'todo'],
    ])
    expect(preview[3]?.options?.map((option) => option.label)).toEqual([
      'No Status',
      'Todo',
      'In Progress',
      'In Review',
      'Done',
    ])
    const issue = github.issues.at(-1)
    expect(issue).toMatchObject({
      repository: 'acme/atlas',
      number: 4,
      title: 'Fix password reset',
      body: 'Edited.',
      labels: ['bug'],
      assignees: [],
    })
    const item = github.items.at(-1)
    expect(item).toMatchObject({
      project: 'PVT_roadmap',
      content: issue?.id,
      values: { F_status: 'doing', F_priority: 'high' },
    })
    expect(toasts).toEqual(['Created acme/atlas#4 in Roadmap.'])
    expect((await board.getCards()).map((card) => card.id)).toContain(item?.id)
  })

  it('gives a new issue its lane’s milestone, assignee or iteration', async () => {
    await connect()
    await cardsOf()
    const create = async (grouping: string, laneId: string) => {
      await board.setOption?.('swimlanes', grouping)
      await board.getCards()
      answers.push(
        { wanted: 'Something', repository: 'acme/atlas' },
        { title: 'Something', body: '', labels: '', status: 'none' },
      )
      claudeSays.push(JSON.stringify({ title: 'Something', body: '' }))
      await board.runLaneAction?.('new-issue', laneId)
    }
    await create('milestone', 'milestone:acme/atlas:v1')
    expect(github.issues.at(-1)?.milestone).toBe('v1')
    await create('assignee', 'assignee:sam')
    expect(github.issues.at(-1)?.assignees).toEqual(['sam'])
    await create('field:F_sprint', 'field:F_sprint:it1')
    expect(github.items.at(-1)?.values).toEqual({ F_sprint: 'it1' })
    expect(toasts).toHaveLength(3)
  })

  it('creates a draft in the project from the Project menu', async () => {
    await connect()
    await cardsOf()
    answers.push(
      { wanted: 'Plan the party', repository: 'draft' },
      { title: 'Plan the party', body: 'Cake.', status: 'todo' },
    )
    claudeSays.push(JSON.stringify({ title: 'Plan the party', body: 'Cake.', labels: ['bug'] }))
    await board.setOption?.('project', 'new')
    // A draft has no labels.
    expect(asked[0]?.instructions).toContain('Labels: (none)')
    expect(dialogs.at(-1)?.fields?.map((field) => field.id)).toEqual(['title', 'body', 'status'])
    expect(github.drafts.at(-1)).toMatchObject({ title: 'Plan the party', body: 'Cake.' })
    expect(github.items.at(-1)?.values).toEqual({ F_status: 'todo' })
    expect(toasts).toEqual(['Created Plan the party in Roadmap.'])
  })

  it('asks again when the repository, Claude or a label won’t do', async () => {
    await connect()
    await cardsOf()
    answers.push(
      { wanted: 'Faster builds', repository: 'acme/beacon' },
      { wanted: 'Faster builds', repository: 'acme/atlas' },
      { wanted: 'Faster builds', repository: 'acme/atlas' },
      { title: 'Faster builds', body: 'Not JSON at all.', labels: 'speed', status: 'none' },
      { title: 'Faster builds', body: 'Not JSON at all.', labels: '', status: 'none' },
    )
    claudeSays.push(new Error('Claude is busy.'), 'Not JSON at all.')
    await board.setOption?.('project', 'new')
    expect(dialogs.slice(-4).map((dialog) => dialog.message?.split('\n')[0])).toEqual([
      'acme/beacon has issues turned off. Choose another repository.',
      'Claude couldn’t draft it. Claude is busy.',
      'In Roadmap.',
      'acme/atlas has no label “speed”.',
    ])
    // What wasn't JSON is kept, for the user to mend.
    expect(dialogs.at(-2)?.fields?.[0]?.value).toBe('Faster builds')
    expect(github.issues.at(-1)).toMatchObject({ title: 'Faster builds', labels: [] })
    // Nothing chosen: no status.
    expect(github.items.at(-1)?.values).toEqual({})
  })

  it('declares what it uses', () => {
    // With changes, it hears of them too.
    deactivate?.()
    events = new Map()
    changesApi = {}
    activate(context())
    const { contributes, permissions } = packageJson.batonstand
    expect(contributes.agentTools.map((tool) => tool.name).sort()).toEqual([...tools.keys()].sort())
    expect(contributes.commands.map((command) => command.id).sort()).toEqual(
      [...commands.keys()].sort(),
    )
    expect(permissions.events.sort()).toEqual([...events.keys()].sort())
    const pattern = new RegExp(`^(?:${contributes.mentions[0]?.pattern})$`)
    expect(pattern.test('acme/atlas#12')).toBe(true)
    expect(pattern.test('atlas#12')).toBe(false)
  })
})

describe('references', () => {
  it('reads owner/name#number and addresses', () => {
    expect(parseReference('acme/atlas#12')).toEqual({ owner: 'acme', name: 'atlas', number: 12 })
    expect(parseReference('https://github.com/acme/at.las/pull/3/files')).toBeUndefined()
    expect(parseReference('https://github.com/acme/at.las/pull/3')).toEqual({
      owner: 'acme',
      name: 'at.las',
      number: 3,
    })
    expect(parseReference('https://evil.example/acme/atlas/issues/1')).toBeUndefined()
    expect(parseReference('#12')).toBeUndefined()
  })

  it('knows a repository from its remote', () => {
    expect(remoteName('git@github.com:Acme/Atlas.git')).toBe('acme/atlas')
    expect(remoteName('https://github.com/acme/atlas')).toBe('acme/atlas')
    expect(remoteName('https://gitlab.com/acme/atlas.git')).toBeUndefined()
    expect(remoteName(null)).toBeUndefined()
  })
})

describe('items as changes', () => {
  type Ticket = {
    title?: string
    changeId?: string
    refs?: { key: string; url: string }[]
    repositoryIds?: string[]
    files?: { path: string; contents: string }[]
    firstMessage?: { message: string }
  }
  let tickets: Ticket[]
  let made: { id: string; title: string; archived: boolean; workspaceIds: string[] }[]
  let choose: (
    ticket: Ticket,
  ) => { id: string; title: string; archived: boolean; workspaceIds: string[] } | null

  beforeEach(() => {
    deactivate?.()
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
          workspaces: [{ id: `w-${change.id}`, name: 'atlas', repositoryId: 'r1' }],
          failed: [],
        }
      },
    }
    activate(context())
  })
  const heard = (name: string, event: Record<string, unknown>) => events.get(name)?.(event as never)
  const assign = async () => {
    // The first time in a project, where items move is asked.
    if (!kv.has('statuses:PVT_roadmap') && ![...kv.keys()].some((k) => k.includes('PVT_roadmap'))) {
      answers.push({})
    }
    await board.runAction?.('assign', 'PVTI_1')
  }

  it('hands the issue to the app’s dialog, each repository told how to refer to it', async () => {
    await connect()
    await board.getColumns()
    await assign()
    expect(created).toEqual([])
    expect(tickets[0]).toMatchObject({
      title: 'acme/atlas#1: Fix the sign-in form',
      refs: [
        { kind: 'github', key: 'acme/atlas#1', url: 'https://github.com/acme/atlas/issues/1' },
      ],
      repositoryIds: ['r1'],
      files: [{ path: 'atlas-1.md' }],
    })
    const message = tickets[0]?.firstMessage?.message ?? ''
    expect(message).toContain('If your repository is acme/atlas, write “Closes acme/atlas#1”')
    expect(message).toContain('in any other, write “Part of acme/atlas#1”')
    expect(github.statusOf('PVTI_1')).toBe('In Progress')
    expect((await board.getCards()).find((c) => c.id === 'PVTI_1')?.linkedWorkspaceId).toBe('w-c1')
    expect((await board.getCards()).find((c) => c.id === 'PVTI_1')?.badges).toContain(
      '◆ Change 1 · 1 workspace',
    )
  })

  it('starts nothing when the dialog is cancelled', async () => {
    await connect()
    await board.getColumns()
    choose = () => null
    await assign()
    expect(github.comments).toEqual([])
    expect(github.statusOf('PVTI_1')).not.toBe('In Progress')
  })

  it('moves the item with its change, and back when a workspace joins', async () => {
    await connect()
    await board.getColumns()
    await assign()
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    expect(github.statusOf('PVTI_1')).toBe('In Review')
    await heard('change.workspace.added', { changeId: 'c1', workspaceId: 'w2' })
    expect(github.statusOf('PVTI_1')).toBe('In Progress')
    await heard('change.pullRequests', { changeId: 'c1', state: 'open' })
    await heard('change.pullRequests', { changeId: 'c1', state: 'merged' })
    expect(github.statusOf('PVTI_1')).toBe('Done')
    await heard('change.pullRequests', { changeId: 'c9', state: 'open' })
    expect(toasts).toEqual([])
  })

  it('offers the issue’s change again, unless it has been archived', async () => {
    await connect()
    await board.getColumns()
    await assign()
    await assign()
    expect(tickets.map((t) => t.changeId)).toEqual([undefined, 'c1'])
    for (const change of made) change.archived = true
    await assign()
    expect(tickets[2]?.changeId).toBeUndefined()
  })
})
