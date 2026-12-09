import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'

/** What a tool answers: text, and for some, pictures. */
export type ToolAnswer =
  | string
  | { text: string; images?: readonly { data: string; mimeType: string }[] }

/** A tool to serve: the same shape agent-claude's `ServerTool` has. */
export interface HttpTool {
  name: string
  description: string
  input: z.ZodRawShape
  readOnly?: boolean
  run(input: Record<string, unknown>): Promise<ToolAnswer>
}

export interface ToolEndpoint {
  url: string
  /** Sent as `Authorization: Bearer …`: other programs on this Mac can't use the tools. */
  token: string
  close(): Promise<void>
}

const MAX_BODY = 10 * 1024 * 1024

async function body(request: IncomingMessage): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('Too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const sameToken = (given: string | undefined, token: string) => {
  const a = Buffer.from(given ?? '')
  const b = Buffer.from(`Bearer ${token}`)
  return a.length === b.length && timingSafeEqual(a, b)
}

function describe(tool: HttpTool) {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(tool.input)) as Record<
    string,
    unknown
  >
  return {
    name: tool.name,
    description: tool.description,
    inputSchema,
    annotations: { readOnlyHint: tool.readOnly ?? false },
  }
}

async function call(tool: HttpTool, args: unknown) {
  const parsed = z.object(tool.input).safeParse(args ?? {})
  if (!parsed.success) {
    return {
      content: [{ type: 'text', text: `Invalid input: ${parsed.error.message}` }],
      isError: true,
    }
  }
  try {
    const answer = await tool.run(parsed.data as Record<string, unknown>)
    const { text, images = [] } = typeof answer === 'string' ? { text: answer } : answer
    return {
      content: [{ type: 'text', text }, ...images.map((image) => ({ type: 'image', ...image }))],
    }
  } catch (error) {
    return { content: [{ type: 'text', text: (error as Error).message }], isError: true }
  }
}

/**
 * Serves `tools` as an MCP server over HTTP on a port of this Mac's loopback, for an agent that
 * can't run one in its own process. Plain JSON answers only (no streaming, no sessions).
 */
export async function serveTools(name: string, tools: readonly HttpTool[]): Promise<ToolEndpoint> {
  const token = randomBytes(24).toString('hex')
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  const reply = (response: ServerResponse, status: number, payload?: unknown) => {
    response.writeHead(status, payload === undefined ? {} : { 'content-type': 'application/json' })
    response.end(payload === undefined ? undefined : JSON.stringify(payload))
  }
  const server = createServer((request, response) => {
    void (async () => {
      if (!sameToken(request.headers.authorization, token)) return reply(response, 401)
      if (request.method !== 'POST') return reply(response, 405)
      let message: { id?: number | string; method?: string; params?: Record<string, unknown> }
      try {
        message = JSON.parse(await body(request))
      } catch {
        return reply(response, 400)
      }
      const { id, method, params } = message
      // Notifications get no answer.
      if (id === undefined) return reply(response, 202)
      const result = (value: unknown) => reply(response, 200, { jsonrpc: '2.0', id, result: value })
      const failure = (code: number, text: string) =>
        reply(response, 200, { jsonrpc: '2.0', id, error: { code, message: text } })
      switch (method) {
        case 'initialize':
          return result({
            protocolVersion:
              typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name, version: '1.0.0' },
          })
        case 'ping':
          return result({})
        case 'tools/list':
          return result({ tools: tools.map(describe) })
        case 'tools/call': {
          const tool = byName.get(String(params?.name))
          if (!tool) return failure(-32602, `Unknown tool ${String(params?.name)}.`)
          return result(await call(tool, params?.arguments))
        }
        default:
          return failure(-32601, `Unknown method ${String(method)}.`)
      }
    })().catch(() => reply(response, 500))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
