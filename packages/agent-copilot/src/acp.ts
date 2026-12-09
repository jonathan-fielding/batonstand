import { type ChildProcess, spawn } from 'node:child_process'

/**
 * Just enough of the Agent Client Protocol (JSON-RPC 2.0, one message per line) to drive
 * `copilot --acp --stdio`. The transport is a seam, so tests talk to a fake agent.
 */

/** What a transport hands back: where the agent's lines and its end arrive. */
export interface TransportEvents {
  onLine(line: string): void
  /** The agent's process ended (or couldn't start). */
  onExit(reason: string): void
  onStderr?(line: string): void
}

export interface Transport {
  write(line: string): void
  close(): void
}

/** Starts an agent and connects it to `events`. */
export type Connect = (events: TransportEvents) => Transport

/** A JSON-RPC error answer. */
export class AcpError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

/** The agent asked for a method the client doesn't have. */
export class MethodNotFound extends AcpError {
  constructor(method: string) {
    super(-32601, `The client doesn't implement ${method}.`)
  }
}

/** Splits a stream's chunks into lines. */
function lines(emit: (line: string) => void) {
  let buffer = ''
  return (chunk: Buffer | string) => {
    buffer += chunk.toString()
    let end = buffer.indexOf('\n')
    while (end >= 0) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (line) emit(line)
      end = buffer.indexOf('\n')
    }
  }
}

/** Runs `command` with `args` as an agent, speaking over its stdin and stdout. */
export function spawnTransport(
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): Connect {
  return (events) => {
    let child: ChildProcess | undefined
    let ended = false
    const end = (reason: string) => {
      if (ended) return
      ended = true
      events.onExit(reason)
    }
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      queueMicrotask(() => end(`couldn’t start (${String(error)})`))
      return { write: () => {}, close: () => {} }
    }
    child.stdout?.on('data', lines(events.onLine))
    child.stderr?.on(
      'data',
      lines((line) => events.onStderr?.(line)),
    )
    child.stdin?.on('error', () => {})
    child.on('error', (error) => end(`couldn’t start (${error.message})`))
    child.on('exit', (code, signal) =>
      end(signal ? `stopped by ${signal}` : `exited with code ${code ?? '?'}`),
    )
    return {
      write: (line) => {
        child?.stdin?.write(`${line}\n`)
      },
      close: () => {
        // Closing stdin is the polite way; the kill follows for one that ignores it.
        child?.stdin?.end()
        const proc = child
        setTimeout(() => proc?.kill(), 1000).unref()
        proc?.kill('SIGTERM')
      },
    }
  }
}

export interface Handlers {
  /** A notification from the agent (`session/update`). */
  notification(method: string, params: unknown): void
  /** A request from the agent. Throw `MethodNotFound` for what isn't handled. */
  request(method: string, params: unknown): Promise<unknown>
  /** The agent is gone; every request still waiting has been rejected. */
  exit(reason: string): void
}

interface Waiting {
  resolve(result: unknown): void
  reject(error: Error): void
}

/** A JSON-RPC connection to one agent. */
export class AcpConnection {
  private nextId = 1
  private readonly waiting = new Map<number, Waiting>()
  private readonly transport: Transport
  private gone: string | undefined
  private readonly handlers: Handlers

  constructor(connect: Connect, handlers: Handlers, onStderr?: (line: string) => void) {
    this.handlers = handlers
    this.transport = connect({
      onLine: (line) => this.receive(line),
      onExit: (reason) => this.exited(reason),
      onStderr,
    })
  }

  /** Why the agent is gone, if it is. */
  get exitReason(): string | undefined {
    return this.gone
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.gone) return Promise.reject(new Error(`The agent ${this.gone}.`))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (result: unknown) => void, reject })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    if (!this.gone) this.send({ jsonrpc: '2.0', method, params })
  }

  close(): void {
    this.transport.close()
  }

  private send(message: unknown): void {
    this.transport.write(JSON.stringify(message))
  }

  private exited(reason: string): void {
    if (this.gone) return
    this.gone = reason
    for (const { reject } of this.waiting.values()) reject(new Error(`The agent ${reason}.`))
    this.waiting.clear()
    this.handlers.exit(reason)
  }

  private receive(line: string): void {
    let message: {
      id?: number | string
      method?: string
      params?: unknown
      result?: unknown
      error?: { code?: number; message?: string }
    }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.method) {
      if (message.id === undefined) {
        this.handlers.notification(message.method, message.params)
        return
      }
      const id = message.id
      this.handlers.request(message.method, message.params).then(
        (result) => this.send({ jsonrpc: '2.0', id, result: result ?? null }),
        (error: unknown) =>
          this.send({
            jsonrpc: '2.0',
            id,
            error: {
              code: error instanceof AcpError ? error.code : -32603,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      )
      return
    }
    if (typeof message.id !== 'number') return
    const waiting = this.waiting.get(message.id)
    if (!waiting) return
    this.waiting.delete(message.id)
    if (message.error) {
      waiting.reject(new AcpError(message.error.code ?? -32603, message.error.message ?? 'Failed'))
    } else {
      waiting.resolve(message.result)
    }
  }
}
