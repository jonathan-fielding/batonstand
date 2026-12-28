import type { Workspace } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMarkViewed, useSidebarChanges } from './sidebar-data.ts'

// There's no renderer here: the effect runs at once, and the test keeps its cleanup.
const fake = vi.hoisted(() => ({
  cleanup: undefined as (() => void) | undefined,
  invalidate: vi.fn(),
}))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (run: () => (() => void) | undefined) => {
    fake.cleanup = run()
  },
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}))
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: fake.invalidate }),
}))

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const invalidated = () => fake.invalidate.mock.calls.map(([filter]) => filter.queryKey[0])

let backend: string
let focused: boolean
let streams: { onItem(): void; onEnd(): void; unsubscribe: ReturnType<typeof vi.fn> }[]
const invoke = vi.fn(async () => ({}))

beforeEach(() => {
  vi.useFakeTimers()
  fake.cleanup = undefined
  fake.invalidate.mockClear()
  invoke.mockClear()
  backend = 'running'
  focused = true
  streams = []
  vi.stubGlobal('document', { hasFocus: () => focused })
  vi.stubGlobal('window', {
    api: {
      invoke,
      backend: { getStatus: async () => ({ state: backend }) },
      subscribe: (_name: string, _input: unknown, handlers: { onItem(): void; onEnd(): void }) => {
        const unsubscribe = vi.fn()
        streams.push({ ...handlers, unsubscribe })
        return unsubscribe
      },
    },
  })
})

afterEach(() => {
  fake.cleanup?.()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('sidebar changes', () => {
  const open = async () => {
    useSidebarChanges()
    await wait(0)
  }

  it('refetches every list on each signal', async () => {
    await open()
    streams[0]?.onItem()
    expect(invalidated()).toEqual([
      'workspaces',
      'changes',
      'repos',
      'sessions',
      'reviews',
      'artifacts-all',
    ])
  })

  it('subscribes again when the stream drops, waiting longer until it hears back', async () => {
    await open()
    streams[0]?.onEnd()
    await wait(250)
    expect(streams).toHaveLength(2)
    streams[1]?.onEnd()
    await wait(499)
    expect(streams).toHaveLength(2)
    await wait(1)
    expect(streams).toHaveLength(3)
    streams[2]?.onItem()
    streams[2]?.onEnd()
    await wait(250)
    expect(streams).toHaveLength(4)
  })

  it('waits for the backend to be running', async () => {
    backend = 'starting'
    await open()
    expect(streams).toHaveLength(0)
    backend = 'running'
    await wait(250)
    expect(streams).toHaveLength(1)
  })

  it('stops when closed', async () => {
    await open()
    fake.cleanup?.()
    expect(streams[0]?.unsubscribe).toHaveBeenCalled()
    streams[0]?.onEnd()
    await wait(10_000)
    expect(streams).toHaveLength(1)
  })
})

describe('marking a workspace viewed', () => {
  const workspace = (unread: boolean) => ({ id: 'w', unread }) as Workspace

  it('clears the mark and refetches workspaces', async () => {
    useMarkViewed(workspace(true))
    await wait(0)
    expect(invoke).toHaveBeenCalledWith('workspaces.markViewed', { id: 'w' })
    expect(invalidated()).toEqual(['workspaces'])
  })

  it('leaves the mark while the window is in the background', () => {
    focused = false
    useMarkViewed(workspace(true))
    expect(invoke).not.toHaveBeenCalled()
  })

  it('does nothing with nothing unread', () => {
    useMarkViewed(workspace(false))
    useMarkViewed(undefined)
    expect(invoke).not.toHaveBeenCalled()
  })
})
