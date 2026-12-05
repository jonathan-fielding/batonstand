import { randomUUID } from 'node:crypto'
import { mcpSignIn, mcpSignOut, mcpStatuses, type RemoteMcpServer } from '@batonstand/agent-claude'
import type { Logger } from '@batonstand/logger'
import {
  MAX_MCP_SERVERS,
  type McpServer,
  type McpServerInput,
  type McpStatus,
  mcpUrlAllowed,
  ProtocolError,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import type { Secrets } from '../secrets.ts'

type Row = NonNullable<ReturnType<Database['reads']['getMcpServer']>>
type Probe = Omit<Parameters<typeof mcpStatuses>[0], 'servers' | 'signal'>

/** What a server's secret holds, as stored. */
const Secret = z.object({
  token: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
})
type Secret = z.infer<typeof Secret>

/** Where a server's token or header values are kept. */
export const mcpSecretKey = (id: string) => `mcp.${id}`

const MAX_ERROR = 500

const refused = (message: string) => new ProtocolError('invalid_input', message)

const toServer = (row: Row): McpServer => ({
  id: row.id,
  name: row.name,
  url: row.url,
  transport: row.transport,
  auth: row.auth,
  headerNames: row.headerNames,
  enabled: row.enabled,
  usageLogging: row.usageLogging,
})

const sameSite = (a: string, b: string) => new URL(a).origin === new URL(b).origin

export interface McpServiceOptions {
  db: Database
  secrets: Pick<Secrets, 'get' | 'set' | 'delete'>
  /** How to start Claude Code to check and sign in to servers. */
  claude: () => Promise<Probe>
  logger?: Pick<Logger, 'info' | 'warn'>
}

/**
 * The user's own MCP servers. Tokens and header values are kept as secrets;
 * OAuth sign-ins are made and kept by Claude Code, which also does the checking, so a check
 * shows what chats will see.
 */
export function createMcpService({ db, secrets, claude, logger }: McpServiceOptions) {
  /** Servers being signed in to: one attempt at a time each. */
  const signingIn = new Set<string>()

  function find(id: string): Row {
    const row = db.reads.getMcpServer(id)
    if (!row) throw new ProtocolError('not_found', 'That server no longer exists.')
    return row
  }

  async function readSecret(id: string): Promise<Secret | undefined> {
    try {
      const stored = await secrets.get(mcpSecretKey(id))
      return stored ? Secret.parse(JSON.parse(stored)) : undefined
    } catch (error) {
      logger?.warn(`couldn't read the secret of MCP server ${id}: ${(error as Error).message}`)
      return undefined
    }
  }

  /** What Claude Code is given for a server; undefined if its secret can't be read. */
  async function configOf(row: Row): Promise<RemoteMcpServer | undefined> {
    const config: RemoteMcpServer = { type: row.transport, url: row.url }
    if (row.auth === 'none' || row.auth === 'oauth') return config
    const secret = await readSecret(row.id)
    if (row.auth === 'bearer') {
      if (!secret?.token) return undefined
      return { ...config, headers: { Authorization: `Bearer ${secret.token}` } }
    }
    const headers = secret?.headers
    if (!headers || !row.headerNames.every((name) => headers[name])) return undefined
    return { ...config, headers }
  }

  async function configs(rows: readonly Row[]) {
    const found: Record<string, RemoteMcpServer> = {}
    const unreadable: Row[] = []
    for (const row of rows) {
      const config = await configOf(row)
      if (config) found[row.name] = config
      else unreadable.push(row)
    }
    return { found, unreadable }
  }

  /** The secret a server saved with `input` should have: new values, or those kept. */
  async function secretFor(input: McpServerInput, before: Row | undefined) {
    // A stored secret is only ever sent to the site it was entered for.
    const moved = before !== undefined && !sameSite(before.url, input.url)
    const kept = before && !moved && before.auth === input.auth ? before : undefined
    const stored = kept ? await readSecret(kept.id) : undefined
    const again = moved ? 'The address is on another site, so enter ' : 'Enter '
    if (input.auth === 'bearer') {
      const token = input.token ?? stored?.token
      if (!token) throw refused(`${again}the token.`)
      return { token }
    }
    if (input.auth !== 'headers') return undefined
    const asked = input.headers ?? []
    if (asked.length === 0) throw refused('Add at least one header.')
    if (new Set(asked.map((h) => h.name.toLowerCase())).size !== asked.length) {
      throw refused('A header is named twice.')
    }
    const headers: Record<string, string> = {}
    for (const { name, value } of asked) {
      const held = value ?? stored?.headers?.[name]
      if (!held) throw refused(`${again}the value of ${name}.`)
      headers[name] = held
    }
    return { headers }
  }

  async function forget(row: Row) {
    if (row.auth !== 'oauth') return
    try {
      const config = { type: row.transport, url: row.url }
      await mcpSignOut({ ...(await claude()), servers: { [row.name]: config }, name: row.name })
    } catch (error) {
      logger?.warn(`couldn't sign out of ${row.name}: ${(error as Error).message}`)
    }
  }

  return {
    list: (): McpServer[] => db.reads.listMcpServers().map(toServer),

    async save(input: McpServerInput): Promise<McpServer> {
      const before = input.id ? find(input.id) : undefined
      const all = db.reads.listMcpServers()
      if (!before && all.length >= MAX_MCP_SERVERS) {
        throw refused(`At most ${MAX_MCP_SERVERS} servers.`)
      }
      const name = input.name.toLowerCase()
      if (all.some((row) => row.id !== before?.id && row.name.toLowerCase() === name)) {
        throw new ProtocolError('already_exists', `There is already a server “${input.name}”.`)
      }
      const secret = await secretFor(input, before)
      // Claude Code keeps a sign-in under the server's name and address.
      const signInLost =
        before && (before.name !== input.name || before.url !== input.url || input.auth !== 'oauth')
      if (signInLost) await forget(before)
      const id = before?.id ?? randomUUID()
      if (secret) await secrets.set(mcpSecretKey(id), JSON.stringify(secret))
      else if (before) await secrets.delete(mcpSecretKey(id))
      const row = await db.write('saveMcpServer', {
        id,
        name: input.name,
        url: input.url,
        transport: input.transport,
        auth: input.auth,
        headerNames: Object.keys(secret?.headers ?? {}),
        enabled: before?.enabled ?? true,
        // A name the user let be shown was the old one.
        usageLogging:
          before?.usageLogging === 'name' && before.name !== input.name
            ? 'count'
            : (before?.usageLogging ?? 'count'),
      })
      return toServer(row)
    },

    async setEnabled(id: string, enabled: boolean) {
      const { createdAt: _, updatedAt: __, ...row } = find(id)
      await db.write('saveMcpServer', { ...row, enabled })
    },

    async setUsageLogging(id: string, usageLogging: McpServer['usageLogging']) {
      const { createdAt: _, updatedAt: __, ...row } = find(id)
      await db.write('saveMcpServer', { ...row, usageLogging })
    },

    async remove(id: string) {
      const row = db.reads.getMcpServer(id)
      if (!row) return
      await forget(row)
      await secrets.delete(mcpSecretKey(id))
      await db.write('deleteMcpServer', { id })
    },

    /** What a repository's chats are given: the servers that are on and not left out. */
    async forSession(repoId: string): Promise<Record<string, RemoteMcpServer>> {
      const excluded = new Set(db.reads.getRepo(repoId)?.excludedMcpServers ?? [])
      const rows = db.reads.listMcpServers().filter((row) => row.enabled && !excluded.has(row.id))
      const { found, unreadable } = await configs(rows)
      for (const row of unreadable) {
        logger?.warn(`leaving out ${row.name}: its token or headers can't be read`)
      }
      return found
    },

    async check(): Promise<McpStatus[]> {
      const rows = db.reads.listMcpServers().filter((row) => row.enabled)
      const { found, unreadable } = await configs(rows)
      const answers = await mcpStatuses({ ...(await claude()), servers: found }).catch(
        (error: Error) => {
          if (error instanceof ProtocolError) throw error
          throw new ProtocolError('agent_unavailable', error.message.slice(0, MAX_ERROR))
        },
      )
      const ours = new Set(Object.keys(found))
      const statuses: McpStatus[] = answers
        // The app's in-process tools aren't the user's to check.
        .filter((answer) => answer.source !== 'sdk')
        .map((answer) => ({
          name: answer.name,
          source: ours.has(answer.name) ? 'app' : 'claude',
          state: answer.status,
          ...(answer.error && { error: answer.error.slice(0, MAX_ERROR) }),
          tools: (answer.tools ?? []).map((tool) => tool.name),
        }))
      for (const row of unreadable) {
        statuses.push({
          name: row.name,
          source: 'app',
          state: 'failed',
          error: 'Its token or headers can’t be read. Edit it and enter them again.',
          tools: [],
        })
      }
      return statuses.sort((a, b) => a.name.localeCompare(b.name))
    },

    async signIn(
      id: string,
      { signal, onUrl }: { signal: AbortSignal; onUrl: (url: string) => void },
    ) {
      const row = find(id)
      if (row.auth !== 'oauth') throw refused(`${row.name} doesn’t sign in with OAuth.`)
      if (signingIn.has(id)) throw refused(`A sign-in to ${row.name} is already under way.`)
      signingIn.add(id)
      try {
        await mcpSignIn({
          ...(await claude()),
          servers: { [row.name]: { type: row.transport, url: row.url } },
          name: row.name,
          signal,
          onUrl: (url) => {
            // The server chooses this address, and it'll be opened.
            if (!mcpUrlAllowed(url)) {
              throw refused('The server’s sign-in page isn’t an https address.')
            }
            onUrl(url)
          },
        })
      } catch (error) {
        if (error instanceof ProtocolError || signal.aborted) throw error
        throw refused(`Couldn’t sign in: ${(error as Error).message.slice(0, MAX_ERROR)}`)
      } finally {
        signingIn.delete(id)
      }
    },

    async signOut(id: string) {
      const row = find(id)
      if (row.auth !== 'oauth') return
      await mcpSignOut({
        ...(await claude()),
        servers: { [row.name]: { type: row.transport, url: row.url } },
        name: row.name,
      }).catch((error: Error) => {
        throw refused(`Couldn’t sign out: ${error.message.slice(0, MAX_ERROR)}`)
      })
    },
  }
}

export type McpService = ReturnType<typeof createMcpService>
