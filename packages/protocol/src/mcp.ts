import { z } from 'zod'
import { isLocalHost, parseAddress } from './preview.ts'

/**
 * The user's own MCP servers: remote servers whose tools chats get, in every
 * repository but those that leave them out. Their tokens are kept with the app's other secrets
 * and never sent back to a window; OAuth sign-ins are Claude Code's to keep.
 */

/** What can be counted of a server's tools: only that one was used, its name too, or nothing. */
export const McpUsageLogging = z.enum(['count', 'name', 'off'])
export type McpUsageLogging = z.infer<typeof McpUsageLogging>

export const MAX_MCP_SERVERS = 30
export const MAX_MCP_HEADERS = 20

/**
 * Part of its tools' names (`mcp__<server>__<tool>`), so letters and digits with single
 * hyphens or underscores between them. `batonstand` is the app's own.
 */
export const McpServerName = z
  .string()
  .max(40)
  .regex(/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/, 'letters, digits, and single “-” or “_” between')
  .refine((name) => name.toLowerCase() !== 'batonstand', 'that name is the app’s own')

/**
 * Whether a server may be reached at an address: https, or http on this Mac only, so a token
 * is never sent in the clear. No name or password in it.
 */
export function mcpUrlAllowed(address: string): boolean {
  const url = parseAddress(address)
  if (!url || url.username || url.password) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLocalHost(url.hostname))
}

export const McpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine(mcpUrlAllowed, 'an https address, or http on this Mac')

/** How the server speaks: streamable HTTP, or the older server-sent events. */
export const McpTransport = z.enum(['http', 'sse'])
export type McpTransport = z.infer<typeof McpTransport>

export const McpAuth = z.enum(['none', 'bearer', 'headers', 'oauth'])
export type McpAuth = z.infer<typeof McpAuth>

export const McpHeaderName = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, 'not a header name')

/** A header value or token: one line, so it can't smuggle in more. */
const SecretLine = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[\x20-\x7e\t]+$/, 'one line of plain characters')

export const McpServer = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  transport: McpTransport,
  auth: McpAuth,
  /** With `headers` auth, which are sent; their values stay secret. */
  headerNames: z.array(z.string()),
  enabled: z.boolean(),
  /** What extensions that count usage hear of its tools. */
  usageLogging: McpUsageLogging,
})
export type McpServer = z.infer<typeof McpServer>

export const McpServerInput = z.object({
  /** The server to change; without it, a new one. */
  id: z.string().optional(),
  name: McpServerName,
  url: McpUrl,
  transport: McpTransport,
  auth: McpAuth,
  /** With `bearer` auth; left out to keep the stored one. */
  token: SecretLine.optional(),
  /** With `headers` auth; a header without a value keeps the stored one. */
  headers: z
    .array(z.object({ name: McpHeaderName, value: SecretLine.optional() }))
    .max(MAX_MCP_HEADERS)
    .optional(),
})
export type McpServerInput = z.infer<typeof McpServerInput>

export const McpState = z.enum(['connected', 'failed', 'needs-auth', 'pending', 'disabled'])
export type McpState = z.infer<typeof McpState>

/** How a server answered a check, as Claude Code sees it. */
export const McpStatus = z.object({
  name: z.string(),
  /** Set up here, or in Claude Code (`claude mcp add`, plugins, connectors). */
  source: z.enum(['app', 'claude']),
  state: McpState,
  error: z.string().optional(),
  tools: z.array(z.string()),
})
export type McpStatus = z.infer<typeof McpStatus>

/** Where a sign-in has got to. */
export const McpSignIn = z.discriminatedUnion('state', [
  /** The user's approval is awaited, at `url`. Ending the stream stops waiting. */
  z.object({ state: z.literal('waiting'), url: z.string() }),
  z.object({ state: z.literal('done') }),
])
export type McpSignIn = z.infer<typeof McpSignIn>

export const mcpCommands = {
  /** The servers set up here, by name. */
  list: { input: z.object({}), output: z.object({ servers: z.array(McpServer) }) },
  /** Adds a server or changes one. A changed address asks for its secrets again. */
  save: { input: McpServerInput, output: z.object({ server: McpServer }) },
  setEnabled: { input: z.object({ id: z.string(), enabled: z.boolean() }), output: z.object({}) },
  setUsageLogging: {
    input: z.object({ id: z.string(), usageLogging: McpUsageLogging }),
    output: z.object({}),
  },
  /** Removes a server, its secrets and any sign-in. */
  delete: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** Connects to every server that's on, and those Claude Code has of its own. */
  check: { input: z.object({}), output: z.object({ statuses: z.array(McpStatus) }) },
  /** Forgets an OAuth sign-in. */
  signOut: { input: z.object({ id: z.string() }), output: z.object({}) },
}
