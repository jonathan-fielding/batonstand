import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

/**
 * A stand-in MCP server for tests, on this Mac: streamable HTTP with plain JSON answers and one
 * tool, `shout`. It can ask for headers, or for a "sign-in": visiting `/authorize` approves it
 * and `POST /signout` takes that back.
 */
export interface FakeMcpServer {
  /** The MCP endpoint. */
  url: string
  /** Each request made to the endpoint: its method, headers and, for a tool call, arguments. */
  calls: { method: string; headers: IncomingMessage['headers']; args?: unknown }[]
  /** Whether the sign-in has been approved. */
  approved(): boolean
  close(): Promise<void>
}

export async function startFakeMcp({
  headers = {},
  oauth = false,
}: {
  /** Headers every request must carry, by lower-case name. */
  headers?: Record<string, string>
  oauth?: boolean
} = {}): Promise<FakeMcpServer> {
  const calls: FakeMcpServer['calls'] = []
  let approved = false

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    if (request.url === '/authorize') {
      approved = true
      return send(response, 200, { approved: true })
    }
    if (request.url === '/signout') {
      approved = false
      return send(response, 200, {})
    }
    if (request.url !== '/mcp' || request.method !== 'POST') return send(response, 404, {})
    const message = JSON.parse(text) as {
      id?: number
      method: string
      params?: { arguments?: unknown }
    }
    calls.push({
      method: message.method,
      headers: request.headers,
      ...(message.method === 'tools/call' && { args: message.params?.arguments }),
    })
    const missing = Object.entries(headers).some(([name, value]) => request.headers[name] !== value)
    if (missing || (oauth && !approved)) return send(response, 401, {})
    if (message.id === undefined) return send(response, 202, {})
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      },
      'tools/list': {
        tools: [
          {
            name: 'shout',
            description: 'Says a word loudly.',
            inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
          },
        ],
      },
      'tools/call': {
        content: [
          {
            type: 'text',
            text: `${String((message.params?.arguments as { word?: string })?.word).toUpperCase()}!`,
          },
        ],
      },
    }
    const result = results[message.method]
    return send(response, 200, {
      jsonrpc: '2.0',
      id: message.id,
      ...(result ? { result } : { error: { code: -32601, message: 'No such method' } }),
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    approved: () => approved,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
