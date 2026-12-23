import type { Change, Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import type { Database } from '../db/index.ts'
import { createAppEvents } from './events.ts'

type Pull = ReturnType<Database['reads']['listPullRequests']>[number]

/** The app's state, changed by hand. */
function watched() {
  const state = {
    wanted: true,
    status: 'in-progress' as Workspace['status'],
    chats: [] as { id: string; workspaceId: string; status: string }[],
    pulls: [] as Pull[],
    looked: 0,
    /** The workspaces, all in the change `c`. */
    members: ['w'],
    /** The change `c`, as the app lists it. */
    change: {
      id: 'c',
      title: 'Billing',
      status: 'in-progress',
      workspaceIds: ['w'],
      archivedAt: null,
      createdAt: Date.now() - 60_000,
      breaking: [] as unknown[],
      refs: [] as unknown[],
    } as unknown as Change,
    changes: false,
  }
  const heard: unknown[] = []
  /** What was told of usage: the call and what it was about. */
  const counted: unknown[][] = []
  const count =
    (name: string) =>
    (...args: unknown[]) =>
      void counted.push([name, ...args])
  let changed = () => {}
  const events = createAppEvents({
    db: {
      reads: {
        getRepo: () => undefined,
        sessionStatuses: () => state.chats,
        listPullRequests: (workspaceId: string) =>
          state.pulls.filter((p) => p.workspaceId === workspaceId),
      },
    } as unknown as Database,
    sidebarUpdates: {
      subscribe: (listener) => {
        changed = listener
        return () => {
          changed = () => {}
        }
      },
    },
    workspaces: async () => {
      state.looked++
      return state.members.map(
        (id) => ({ id, changeId: 'c', status: state.status, state: 'ready' }) as Workspace,
      )
    },
    changes: async () => (state.changes ? [state.change] : []),
    wanted: () => state.wanted,
    emit: (name, event) => heard.push({ name, ...event }),
    usage: {
      workspaceChanged: () => {},
      pullRequest: () => {},
      changeCreated: count('created'),
      changeWorkspace: count('workspace'),
      changeShipped: count('shipped'),
      changeArchived: count('archived'),
    },
  })
  return {
    state,
    heard,
    counted,
    events,
    async change() {
      changed()
      await events.refresh()
    },
  }
}

const pull = (state: Pull['state'], workspaceId = 'w', checks?: string) =>
  ({
    id: `p-${workspaceId}`,
    workspaceId,
    status: checks ? { checksState: checks } : null,
    githubRepo: 'acme/widgets',
    number: 3,
    url: 'https://github.com/acme/widgets/pull/3',
    title: 'Fix',
    state,
  }) as Pull

describe('what extensions hear of', () => {
  it('starts from how things are, telling only of changes', async () => {
    const { state, heard, change } = watched()
    state.pulls = [pull('open')]
    await change()
    expect(heard).toEqual([])
    state.status = 'in-review'
    await change()
    await change()
    expect(heard).toEqual([
      {
        name: 'workspace.status',
        workspaceId: 'w',
        changeId: 'c',
        status: 'in-review',
        previous: 'in-progress',
      },
    ])
  })

  it('tells of a pull request seen open, and of its merge', async () => {
    const { state, heard, change } = watched()
    await change()
    // Linked before GitHub has said what it is.
    state.pulls = [pull(null)]
    await change()
    state.pulls = [pull('open')]
    await change()
    state.pulls = [pull('merged')]
    await change()
    const of = {
      workspaceId: 'w',
      changeId: 'c',
      repository: 'acme/widgets',
      number: 3,
      url: 'https://github.com/acme/widgets/pull/3',
      title: 'Fix',
    }
    expect(heard).toEqual([
      { name: 'pullRequest.opened', ...of },
      { name: 'pullRequest.merged', ...of },
    ])
  })

  it('says nothing of one first seen already merged', async () => {
    const { state, heard, change } = watched()
    await change()
    state.pulls = [pull('merged')]
    await change()
    expect(heard).toEqual([])
  })

  it('tells how each chat stands, a new one having been idle', async () => {
    const { state, heard, change } = watched()
    await change()
    state.chats = [{ id: 's', workspaceId: 'w', status: 'idle' }]
    await change()
    state.chats = [{ id: 's', workspaceId: 'w', status: 'running' }]
    await change()
    expect(heard).toEqual([
      {
        name: 'session.state',
        sessionId: 's',
        workspaceId: 'w',
        changeId: 'c',
        state: 'running',
        previous: 'idle',
      },
    ])
  })

  it('looks at nothing while nothing may hear, and starts afresh after', async () => {
    const { state, heard, change } = watched()
    state.wanted = false
    await change()
    expect(state.looked).toBe(0)
    state.wanted = true
    await change()
    state.wanted = false
    await change()
    state.status = 'done'
    state.wanted = true
    await change()
    expect(heard).toEqual([])
  })

  describe('of changes', () => {
    const named = (heard: unknown[]) =>
      (heard as { name: string }[]).filter((event) => event.name.startsWith('change.'))

    it('tells of a change started, a workspace joining or leaving, a status and an archive', async () => {
      const { state, heard, change } = watched()
      state.changes = true
      await change()
      state.members = ['w', 'v']
      state.change = { ...state.change, workspaceIds: ['w', 'v'], status: 'in-review' }
      await change()
      state.members = ['v']
      state.change = { ...state.change, workspaceIds: ['v'], archivedAt: 5 }
      await change()
      expect(named(heard)).toEqual([
        { name: 'change.workspace.added', changeId: 'c', workspaceId: 'v' },
        { name: 'change.status', changeId: 'c', status: 'in-review', previous: 'in-progress' },
        { name: 'change.workspace.removed', changeId: 'c', workspaceId: 'w' },
        { name: 'change.archived', changeId: 'c' },
      ])
    })

    it('tells of a change that appears', async () => {
      const { state, heard, change } = watched()
      state.changes = true
      await change()
      state.change = { ...state.change, id: 'd' }
      await change()
      expect(named(heard)).toEqual([{ name: 'change.created', changeId: 'd' }])
    })

    it('tells once when all of a change’s pull requests are open, passing and merged', async () => {
      const { state, heard, change } = watched()
      state.changes = true
      state.members = ['w', 'v']
      state.change = { ...state.change, workspaceIds: ['w', 'v'] }
      await change()
      state.pulls = [pull('open', 'w')]
      await change()
      // One of two isn't all.
      expect(named(heard)).toEqual([])
      state.pulls = [pull('open', 'w'), pull('open', 'v')]
      await change()
      await change()
      state.pulls = [pull('open', 'w', 'success'), pull('open', 'v', 'success')]
      await change()
      state.pulls = [pull('merged', 'w'), pull('open', 'v', 'success')]
      await change()
      state.pulls = [pull('merged', 'w'), pull('merged', 'v')]
      await change()
      expect(named(heard)).toEqual([
        { name: 'change.pullRequests', changeId: 'c', state: 'open' },
        { name: 'change.pullRequests', changeId: 'c', state: 'passing' },
        { name: 'change.pullRequests', changeId: 'c', state: 'merged' },
      ])
    })

    it('tells of a change of one at the moments it tells of its workspace', async () => {
      const { state, heard, change } = watched()
      state.changes = true
      await change()
      state.pulls = [pull('open')]
      await change()
      expect(heard).toEqual([
        expect.objectContaining({ name: 'pullRequest.opened', changeId: 'c' }),
        { name: 'change.pullRequests', changeId: 'c', state: 'open' },
      ])
    })

    it('tells again when a workspace joins late and every pull request is open again', async () => {
      const { state, heard, change } = watched()
      state.changes = true
      state.pulls = [pull('open', 'w')]
      await change()
      state.members = ['w', 'v']
      state.change = { ...state.change, workspaceIds: ['w', 'v'] }
      await change()
      state.pulls = [pull('open', 'w'), pull('open', 'v')]
      await change()
      expect(named(heard).map((e) => (e as { state?: string }).state ?? 'joined')).toEqual([
        'joined',
        'open',
      ])
    })
  })

  describe('as usage', () => {
    it('counts a change started, with how big and whether from a ticket, and its shipping', async () => {
      const { state, counted, change } = watched()
      state.changes = true
      state.members = ['w', 'v']
      await change()
      state.change = {
        ...state.change,
        id: 'd',
        workspaceIds: ['w', 'v'],
        refs: [{}] as never,
        breaking: [{}] as never,
      }
      await change()
      expect(counted).toEqual([
        [
          'created',
          'd',
          { workspaces: 2, repositories: 2, fromTicket: true },
          { workspaceId: 'w' },
        ],
      ])
      counted.length = 0
      state.pulls = [pull('open', 'w'), pull('open', 'v')].map((p) => p)
      await change()
      state.pulls = [pull('merged', 'w'), pull('merged', 'v')]
      await change()
      const shipped = counted.map(([name, , event]) => [name, (event as { stage?: string }).stage])
      expect(shipped).toEqual([
        ['shipped', 'open'],
        ['shipped', 'merged'],
      ])
      expect(counted[0]?.[2]).toMatchObject({ breaking: true })
      expect((counted[0]?.[2] as { durationMs: number } | undefined)?.durationMs).toBeGreaterThan(0)
    })

    it('counts workspaces joining and leaving, and an archive', async () => {
      const { state, counted, change } = watched()
      state.changes = true
      await change()
      state.members = ['w', 'v']
      state.change = { ...state.change, workspaceIds: ['w', 'v'] }
      await change()
      state.change = { ...state.change, workspaceIds: ['v'], archivedAt: 5 }
      await change()
      expect(
        counted.map(([name, , what]) => [name, typeof what === 'string' ? what : undefined]),
      ).toEqual([
        ['workspace', 'added'],
        ['workspace', 'removed'],
        ['archived', undefined],
      ])
    })
  })
})
