import type { Connect, TransportEvents } from './acp.ts'

type Handler = (params: Record<string, unknown>) => unknown | Promise<unknown>

/** A stand-in for `copilot --acp`, for tests: answers requests from `handlers`, records all. */
export class FakeAgent {
  /** What the client sent: requests (with ids) and notifications. */
  readonly received: { method: string; params: Record<string, unknown>; id?: number }[] = []
  readonly handlers: Record<string, Handler> = {}
  connections = 0
  private events: TransportEvents | undefined
  private nextId = 1000
  private readonly waiting = new Map<number, (result: unknown) => void>()

  readonly connect: Connect = (events) => {
    this.events = events
    this.connections++
    return {
      write: (line) => void this.onWrite(JSON.parse(line)),
      close: () => events.onExit('stopped by SIGTERM'),
    }
  }

  methods(): string[] {
    return this.received.map((r) => r.method)
  }

  /** Sends the client a `session/update`. */
  update(sessionId: string, update: Record<string, unknown>): void {
    this.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
  }

  /** Asks the client something and waits for its answer. */
  ask(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.line({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** The process dies. */
  crash(): void {
    this.events?.onExit('stopped by SIGKILL')
  }

  private line(message: unknown): void {
    this.events?.onLine(JSON.stringify(message))
  }

  private async onWrite(message: {
    id?: number
    method?: string
    params?: Record<string, unknown>
    result?: unknown
  }): Promise<void> {
    if (!message.method) {
      if (message.id !== undefined) this.waiting.get(message.id)?.(message.result)
      return
    }
    const params = message.params ?? {}
    this.received.push({ method: message.method, params, id: message.id })
    if (message.id === undefined) return
    try {
      const result = await this.handlers[message.method]?.(params)
      this.line({ jsonrpc: '2.0', id: message.id, result: result ?? {} })
    } catch (error) {
      this.line({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
      })
    }
  }
}
