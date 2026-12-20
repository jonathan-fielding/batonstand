import type { Workspace } from '@batonstand/protocol'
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
  }
  const heard: unknown[] = []
  let changed = () => {}
  const events = createAppEvents({
    db: {
      reads: {
        getRepo: () => undefined,
        sessionStatuses: () => state.chats,
        listPullRequests: () => state.pulls,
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
      return [{ id: 'w', status: state.status } as Workspace]
    },
    wanted: () => state.wanted,
    emit: (name, event) => heard.push({ name, ...event }),
  })
  return {
    state,
    heard,
    events,
    async change() {
      changed()
      await events.refresh()
    },
  }
}

const pull = (state: Pull['state']) =>
  ({
    id: 'p',
    workspaceId: 'w',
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
      { name: 'workspace.status', workspaceId: 'w', status: 'in-review', previous: 'in-progress' },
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
})
