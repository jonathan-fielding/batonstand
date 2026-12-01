import { z } from 'zod'
import { ProtocolErrorShape } from './errors.ts'

/** Request ids and stream channel and item numbers. */
export const messageId = z.int().nonnegative()
const id = messageId

/** Client → backend. */
export const ClientMessage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('request'), id, command: z.string(), input: z.unknown() }),
  z.object({ kind: z.literal('subscribe'), channel: id, stream: z.string(), input: z.unknown() }),
  z.object({ kind: z.literal('unsubscribe'), channel: id }),
])
export type ClientMessage = z.infer<typeof ClientMessage>

const Result = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: ProtocolErrorShape }),
])

/** The reply to `invoke`. */
export type CommandResult<T> = { ok: true; value: T } | { ok: false; error: ProtocolErrorShape }

/** Backend → client. Stream items are numbered from 0; `stream-end.index` is the item count. */
export const ServerMessage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('response'), id, result: Result }),
  z.object({ kind: z.literal('stream-item'), channel: id, index: id, item: z.unknown() }),
  z.object({
    kind: z.literal('stream-end'),
    channel: id,
    index: id,
    error: ProtocolErrorShape.optional(),
  }),
])
export type ServerMessage = z.infer<typeof ServerMessage>

/** Backend → main, outside the client protocol. */
export const BackendReadyMessage = z.object({
  kind: z.literal('ready'),
  pid: z.int(),
  protocolVersion: z.int(),
})
export type BackendReadyMessage = z.infer<typeof BackendReadyMessage>
