import type { ClientMessage } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendHost } from './backend-host.ts'
import { Relay, type RendererLink } from './relay.ts'

/** Stands in for Electron's backend process: what was sent to it, and what it says. */
const processes = vi.hoisted(() => [] as FakeProcess[])
interface FakeProcess {
  received: unknown[]
  ready(): void
  exit(): void
}

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class Port extends EventEmitter {
    other!: Port
    postMessage(data: unknown) {
      this.other.emit('message', { data })
    }
    start() {}
    close() {}
  }
  class Channel {
    port1 = new Port()
    port2 = new Port()
    constructor() {
      this.port1.other = this.port2
      this.port2.other = this.port1
    }
  }
  return {
    MessageChannelMain: Channel,
    utilityProcess: {
      fork() {
        const child = Object.assign(new EventEmitter(), {
          stdout: undefined,
          stderr: undefined,
          kill() {},
          postMessage(_message: unknown, [port]: Port[]) {
            if (!port) return
            const received: unknown[] = []
            port.on('message', ({ data }) => received.push(data))
            processes.push({
              received,
              ready: () => port.postMessage({ kind: 'ready', pid: 1, protocolVersion: 1 }),
              exit: () => child.emit('exit', 1),
            })
          },
        })
        return child
      },
    },
  }
})

const request = (id: number): ClientMessage => ({
  kind: 'request',
  id,
  command: 'repos.list',
  input: {},
})

function setup() {
  const host = new BackendHost({ entryPath: 'backend.js' })
  const relay = new Relay(host)
  host.onStatus((status) => {
    if (status.state !== 'running') relay.backendDown()
  })
  const replies: unknown[] = []
  const window: RendererLink = { id: 1, send: (message) => replies.push(message) }
  return { host, relay, window, replies }
}

beforeEach(() => {
  processes.length = 0
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('what a window sends before the backend is ready', () => {
  it('is held, and delivered in order once it is', () => {
    const { host, relay, window, replies } = setup()
    host.start()
    relay.fromRenderer(window, request(0))
    relay.fromRenderer(window, request(1))
    expect(processes[0]?.received).toEqual([])
    expect(replies).toEqual([])

    processes[0]?.ready()
    relay.fromRenderer(window, request(2))
    expect(processes[0]?.received).toMatchObject([{ id: 0 }, { id: 1 }, { id: 2 }])
    expect(replies).toEqual([])
  })

  it('fails if the backend exits first, and isn’t sent to the next one', () => {
    const { host, relay, window, replies } = setup()
    host.start()
    relay.fromRenderer(window, request(0))
    processes[0]?.exit()
    expect(replies).toMatchObject([
      { id: 0, result: { ok: false, error: { code: 'backend_unavailable' } } },
    ])

    // Between a crash and the next start there's nothing to hold it for.
    relay.fromRenderer(window, request(1))
    expect(replies).toMatchObject([{ id: 0 }, { id: 1, result: { ok: false } }])

    vi.advanceTimersByTime(60_000)
    processes[1]?.ready()
    expect(processes[1]?.received).toEqual([])
  })
})
