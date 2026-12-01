import {
  type CommandInput,
  type CommandName,
  type CommandOutput,
  commands,
  type StreamInput,
  type StreamItem,
  type StreamName,
  streams,
} from './definitions.ts'
import { describeZodError, type ProtocolErrorShape } from './errors.ts'
import { type ClientMessage, type CommandResult, ServerMessage } from './wire.ts'

/** Where a client sends and receives raw messages (an IPC channel, a MessagePort, …). */
export interface ClientEndpoint {
  send(message: ClientMessage): void
  onMessage(handler: (message: unknown) => void): void
}

export interface ClientOptions {
  /** Called for messages that fail the envelope schema; they are dropped. */
  onInvalidMessage?(description: string): void
}

export interface StreamHandlers<T> {
  onItem(item: T): void
  /** Called once: after the last item, on error, but not after `unsubscribe`. */
  onEnd?(error?: ProtocolErrorShape): void
}

export interface ProtocolClient {
  invoke<N extends CommandName>(
    command: N,
    input: CommandInput<N>,
  ): Promise<CommandResult<CommandOutput<N>>>
  /** Returns an unsubscribe function. */
  subscribe<N extends StreamName>(
    stream: N,
    input: StreamInput<N>,
    handlers: StreamHandlers<StreamItem<N>>,
  ): () => void
}

interface PendingRequest {
  command: CommandName
  resolve(result: CommandResult<unknown>): void
}

interface OpenStream {
  stream: StreamName
  handlers: StreamHandlers<unknown>
  /** Index of the next item to deliver. */
  next: number
  /** Items that arrived ahead of `next`. */
  buffer: Map<number, unknown>
  /** Set by `stream-end`: deliver until `next === endIndex`, then end. */
  endIndex?: number
  endError?: ProtocolErrorShape
}

const failure = (code: ProtocolErrorShape['code'], message: string) =>
  ({ ok: false, error: { code, message } }) as const

/**
 * Validates inputs before they leave and replies when they arrive, and delivers stream items in
 * index order. Messages that fail validation are dropped or turned into errors, never passed on.
 */
export function createClient(
  endpoint: ClientEndpoint,
  options: ClientOptions = {},
): ProtocolClient {
  let nextId = 0
  let nextChannel = 0
  const pending = new Map<number, PendingRequest>()
  const open = new Map<number, OpenStream>()

  function flush(channel: number, entry: OpenStream): void {
    while (entry.buffer.has(entry.next)) {
      const item = entry.buffer.get(entry.next)
      entry.buffer.delete(entry.next)
      entry.next += 1
      entry.handlers.onItem(item)
      if (!open.has(channel)) return // unsubscribed from inside onItem
    }
    if (entry.endIndex !== undefined && entry.next >= entry.endIndex) {
      open.delete(channel)
      entry.handlers.onEnd?.(entry.endError)
    }
  }

  function fail(channel: number, entry: OpenStream, error: ProtocolErrorShape): void {
    open.delete(channel)
    endpoint.send({ kind: 'unsubscribe', channel })
    entry.handlers.onEnd?.(error)
  }

  endpoint.onMessage((raw) => {
    const parsed = ServerMessage.safeParse(raw)
    if (!parsed.success) {
      options.onInvalidMessage?.(describeZodError(parsed.error))
      return
    }
    const message = parsed.data
    switch (message.kind) {
      case 'response': {
        const request = pending.get(message.id)
        if (!request) return
        pending.delete(message.id)
        if (!message.result.ok) {
          request.resolve(message.result)
          return
        }
        const output = commands[request.command].output.safeParse(message.result.value)
        request.resolve(
          output.success
            ? { ok: true, value: output.data }
            : failure('invalid_output', `${request.command}: ${describeZodError(output.error)}`),
        )
        return
      }
      case 'stream-item': {
        const entry = open.get(message.channel)
        if (!entry || message.index < entry.next) return
        const item = streams[entry.stream].item.safeParse(message.item)
        if (!item.success) {
          fail(message.channel, entry, {
            code: 'invalid_output',
            message: `${entry.stream}[${message.index}]: ${describeZodError(item.error)}`,
          })
          return
        }
        entry.buffer.set(message.index, item.data)
        flush(message.channel, entry)
        return
      }
      case 'stream-end': {
        const entry = open.get(message.channel)
        if (!entry) return
        entry.endIndex = message.index
        if (message.error) entry.endError = message.error
        flush(message.channel, entry)
        return
      }
    }
  })

  return {
    invoke(command, input) {
      const definition = commands[command]
      if (!definition) {
        return Promise.resolve(failure('unknown_command', `Unknown command: ${String(command)}`))
      }
      const parsed = definition.input.safeParse(input)
      if (!parsed.success) {
        return Promise.resolve(
          failure('invalid_input', `${command}: ${describeZodError(parsed.error)}`),
        )
      }
      const id = nextId++
      return new Promise((resolve) => {
        pending.set(id, { command, resolve: resolve as PendingRequest['resolve'] })
        endpoint.send({ kind: 'request', id, command, input: parsed.data })
      })
    },

    subscribe(stream, input, handlers) {
      const definition = streams[stream]
      const parsed = definition?.input.safeParse(input)
      if (!parsed?.success) {
        const error: ProtocolErrorShape = parsed
          ? { code: 'invalid_input', message: `${stream}: ${describeZodError(parsed.error)}` }
          : { code: 'unknown_stream', message: `Unknown stream: ${String(stream)}` }
        void Promise.resolve().then(() => handlers.onEnd?.(error))
        return () => {}
      }
      const channel = nextChannel++
      open.set(channel, {
        stream,
        handlers: handlers as StreamHandlers<unknown>,
        next: 0,
        buffer: new Map(),
      })
      endpoint.send({ kind: 'subscribe', channel, stream, input: parsed.data })
      return () => {
        if (!open.delete(channel)) return
        endpoint.send({ kind: 'unsubscribe', channel })
      }
    },
  }
}
