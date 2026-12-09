import { z } from 'zod'
import { CompletionSound } from './attention.ts'
import { PreviewOperation } from './browser-tools.ts'
import { type CommandDefinition, defineCommand, secretCommands, storageKey } from './definitions.ts'
import { ProtocolErrorShape } from './errors.ts'
import { PreviewSites } from './preview.ts'
import { messageId } from './wire.ts'

/**
 * Calls the backend makes to main, for things only main can do (the backend doesn't
 * use Electron APIs). Same shape as commands, in the other direction.
 */
export const hostCalls = {
  /** Only the backend can read a secret; windows have no such command. */
  'secrets.get': defineCommand({
    input: z.object({ key: storageKey }),
    output: z.object({ value: z.string().nullable() }),
  }),
  ...secretCommands,
  /**
   * A chat finished or needs the user: notify them, unless they're looking at it. Main knows
   * what's on screen and which window has the focus.
   */
  'attention.notify': defineCommand({
    input: z.object({
      workspaceId: z.string(),
      /** The chat the notice is about. */
      sessionId: z.string(),
      title: z.string().max(200),
      body: z.string().max(500),
      notification: z.boolean(),
      sound: CompletionSound,
    }),
    output: z.object({}),
  }),
  /** Does something in a workspace's browser preview, for its agent. */
  'preview.agent': defineCommand({
    input: z.object({
      workspaceId: z.string(),
      /** The sites besides this Mac the workspace's preview may show. */
      sites: PreviewSites,
      /** The origins among them the user has allowed this call to use. */
      permitted: z.array(z.string()),
      operation: PreviewOperation,
    }),
    output: z.object({
      result: z.json(),
      /** A JPEG, base64. */
      screenshot: z.string().optional(),
    }),
  }),
  /**
   * Starts a process for an extension. Main sends the port to it, tagged with `key`, before
   * answering, and says when it exits.
   */
  'extensions.start': defineCommand({
    /** The package's name labels what the process prints. */
    input: z.object({ key: z.uuid(), name: z.string().max(214) }),
    output: z.object({}),
  }),
  'extensions.stop': defineCommand({
    input: z.object({ key: z.uuid() }),
    output: z.object({}),
  }),
  /** Which folder each extension's pages are served from, replacing what was served. */
  'extensions.servePages': defineCommand({
    input: z.object({
      pages: z.array(z.object({ id: z.string().regex(/^[0-9a-f]{32}$/), root: z.string().min(1) })),
    }),
    output: z.object({}),
  }),
  /** How many workspaces need the user, for the dock icon. */
  'attention.badge': defineCommand({
    input: z.object({ count: z.int().nonnegative() }),
    output: z.object({}),
  }),
  /** Whether to keep the Mac from sleeping. */
  'power.keepAwake': defineCommand({
    input: z.object({ on: z.boolean() }),
    output: z.object({}),
  }),
} satisfies Record<string, CommandDefinition>

type HostCalls = typeof hostCalls
export type HostCallName = keyof HostCalls
export type HostCallInput<N extends HostCallName> = z.input<HostCalls[N]['input']>
export type HostCallOutput<N extends HostCallName> = z.output<HostCalls[N]['output']>

/** Backend → main. */
export const HostCallMessage = z.object({
  kind: z.literal('host-call'),
  id: messageId,
  method: z.string(),
  input: z.unknown(),
})
export type HostCallMessage = z.infer<typeof HostCallMessage>

/** Main → backend. */
export const HostResultMessage = z.object({
  kind: z.literal('host-result'),
  id: messageId,
  result: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: ProtocolErrorShape }),
  ]),
})
export type HostResultMessage = z.infer<typeof HostResultMessage>
