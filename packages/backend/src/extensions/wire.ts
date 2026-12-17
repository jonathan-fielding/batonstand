import type { TableDeclaration } from '@batonstand/protocol'
import { z } from 'zod'

/**
 * What the app and an extension's host process say to each other over their own port. The host
 * runs the extension's code, so everything from it is checked here before it's used.
 */

export type HostCall =
  | { method: 'command'; command: string }
  | { method: 'pageRequest'; page: string; message: unknown }
  | { method: 'board'; provider: string }
  | { method: 'moveCard'; provider: string; cardId: string; columnId: string }
  | { method: 'cardDetails'; provider: string; cardId: string }
  | { method: 'cardAction'; provider: string; cardId: string; actionId: string }
  | { method: 'laneAction'; provider: string; laneId: string; actionId: string }
  | { method: 'setBoardOption'; provider: string; optionId: string; value: string }
  | { method: 'boardSettings'; provider: string }
  | { method: 'searchMentions'; provider: string; query: string }
  | { method: 'resolveMention'; provider: string; item: string }
  | {
      method: 'agentTool'
      tool: string
      input: Record<string, unknown>
      caller: { workspaceId: string; sessionId: string }
    }
  | { method: 'dialogSearch'; field: string; query: string }
  | { method: 'deactivate' }

export type ToHost =
  | {
      type: 'init'
      extension: {
        name: string
        version: string
        /** The module to load. */
        main: string
        /** Where it may keep files of its own. */
        storageDir: string
        /** Where its files go in a workspace: `.context/ext/<id>`. */
        contextDir: string
        permissions: string[]
        /** Whether its database is kept to the tables it declares. */
        restrictTables: boolean
        /** The declared tables it was granted. */
        tables: TableDeclaration[]
        /** The settings' values, defaults included. */
        settings: Record<string, string | number | boolean>
      }
    }
  | { type: 'call'; id: number; call: HostCall }
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; error: string }
  | { type: 'settings'; settings: Record<string, string | number | boolean>; changed: string }
  /** Something it has permission to hear of. */
  | { type: 'event'; name: string; event: unknown }
  | { type: 'ping' }

export const FromHost = z.discriminatedUnion('type', [
  /** `activate` has returned. */
  z.object({ type: z.literal('ready') }),
  /** It couldn't be loaded, or `activate` threw. */
  z.object({ type: z.literal('failed'), error: z.string() }),
  z.object({ type: z.literal('pong') }),
  z.object({
    type: z.literal('result'),
    id: z.int(),
    ok: z.boolean(),
    value: z.unknown().optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal('request'),
    id: z.int(),
    method: z.string(),
    params: z.unknown().optional(),
  }),
])
export type FromHost = z.infer<typeof FromHost>
