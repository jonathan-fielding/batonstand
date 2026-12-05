import {
  ClientMessage,
  type CommandName,
  type CommandOutput,
  commands,
  describeZodError,
  type ParsedCommandInput,
  type ParsedStreamInput,
  ProtocolError,
  type ProtocolErrorShape,
  type ServerMessage,
  type StreamItem,
  type StreamName,
  streams,
} from '@batonstand/protocol'

interface StreamSink<T> {
  /** Sends one item. Returns false once the client has unsubscribed. */
  next(item: T): boolean
  /** Aborted when the client unsubscribes or the connection closes. */
  readonly signal: AbortSignal
}

export type CommandHandlers = {
  [N in CommandName]: (input: ParsedCommandInput<N>) => CommandOutput<N> | Promise<CommandOutput<N>>
}

export type StreamHandlers = {
  [N in StreamName]: (input: ParsedStreamInput<N>, sink: StreamSink<StreamItem<N>>) => Promise<void>
}

export interface RpcServerOptions {
  commands: CommandHandlers
  streams: StreamHandlers
  send(message: ServerMessage): void
  /** Errors that aren't a `ProtocolError`: handler bugs, logged by the caller. */
  onInternalError?(error: unknown, context: string): void
  /** A command failed, with the code the client was told. */
  onCommandError?(command: CommandName, code: ProtocolErrorShape['code']): void
}

export interface RpcServer {
  handle(raw: unknown): void
  /** Cancels every open stream (the connection is gone). */
  close(): void
}

function toShape(error: unknown, context: string, options: RpcServerOptions): ProtocolErrorShape {
  if (error instanceof ProtocolError) return error.toShape()
  options.onInternalError?.(error, context)
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) }
}

/** Validates client messages, runs handlers and validates what they return. */
export function createRpcServer(options: RpcServerOptions): RpcServer {
  const open = new Map<number, AbortController>()

  async function runCommand(id: number, command: string, input: unknown): Promise<void> {
    const reply = (result: Extract<ServerMessage, { kind: 'response' }>['result']) =>
      options.send({ kind: 'response', id, result })

    if (!Object.hasOwn(commands, command)) {
      reply({
        ok: false,
        error: { code: 'unknown_command', message: `Unknown command: ${command}` },
      })
      return
    }
    const name = command as CommandName
    const definition = commands[name]
    const parsed = definition.input.safeParse(input)
    if (!parsed.success) {
      const message = `${name}: ${describeZodError(parsed.error)}`
      reply({ ok: false, error: { code: 'invalid_input', message } })
      return
    }
    try {
      // The input was parsed with this command's schema, so the handler's type holds.
      const handler = options.commands[name] as (input: unknown) => unknown
      const value = await handler(parsed.data)
      const output = definition.output.safeParse(value)
      if (!output.success) {
        const message = `${name}: ${describeZodError(output.error)}`
        options.onInternalError?.(new Error(message), `command ${name} returned invalid output`)
        reply({ ok: false, error: { code: 'invalid_output', message } })
        return
      }
      reply({ ok: true, value: output.data })
    } catch (error) {
      const shape = toShape(error, `command ${name}`, options)
      options.onCommandError?.(name, shape.code)
      reply({ ok: false, error: shape })
    }
  }

  async function runStream(channel: number, stream: string, input: unknown): Promise<void> {
    let index = 0
    const end = (error?: ProtocolErrorShape) => {
      open.delete(channel)
      options.send(
        error
          ? { kind: 'stream-end', channel, index, error }
          : { kind: 'stream-end', channel, index },
      )
    }

    if (open.has(channel)) {
      // Not `end()`: that would close the stream already using this channel.
      const message = `Channel ${channel} is already open`
      options.send({
        kind: 'stream-end',
        channel,
        index: 0,
        error: { code: 'invalid_request', message },
      })
      return
    }
    if (!Object.hasOwn(streams, stream)) {
      end({ code: 'unknown_stream', message: `Unknown stream: ${stream}` })
      return
    }
    const name = stream as StreamName
    const definition = streams[name]
    const parsed = definition.input.safeParse(input)
    if (!parsed.success) {
      end({ code: 'invalid_input', message: `${name}: ${describeZodError(parsed.error)}` })
      return
    }

    const controller = new AbortController()
    open.set(channel, controller)
    let invalidItem: ProtocolErrorShape | undefined
    const sink: StreamSink<StreamItem<typeof name>> = {
      signal: controller.signal,
      next(item) {
        if (controller.signal.aborted) return false
        const checked = definition.item.safeParse(item)
        if (!checked.success) {
          invalidItem = {
            code: 'invalid_output',
            message: `${name}[${index}]: ${describeZodError(checked.error)}`,
          }
          options.onInternalError?.(
            new Error(invalidItem.message),
            `stream ${name} sent an invalid item`,
          )
          controller.abort()
          return false
        }
        options.send({ kind: 'stream-item', channel, index, item: checked.data })
        index += 1
        return true
      },
    }

    try {
      const handler = options.streams[name] as (
        input: unknown,
        sink: StreamSink<unknown>,
      ) => Promise<void>
      await handler(parsed.data, sink as StreamSink<unknown>)
      if (invalidItem) end(invalidItem)
      else if (controller.signal.aborted)
        open.delete(channel) // unsubscribed: the client expects no end
      else end()
    } catch (error) {
      if (invalidItem) end(invalidItem)
      else if (controller.signal.aborted) open.delete(channel)
      else end(toShape(error, `stream ${name}`, options))
    }
  }

  return {
    handle(raw) {
      const parsed = ClientMessage.safeParse(raw)
      if (!parsed.success) {
        options.onInternalError?.(
          new Error(describeZodError(parsed.error)),
          'invalid client message',
        )
        return
      }
      const message = parsed.data
      switch (message.kind) {
        case 'request':
          void runCommand(message.id, message.command, message.input)
          return
        case 'subscribe':
          void runStream(message.channel, message.stream, message.input)
          return
        case 'unsubscribe':
          open.get(message.channel)?.abort()
          return
      }
    },
    close() {
      for (const controller of open.values()) controller.abort()
      open.clear()
    },
  }
}
