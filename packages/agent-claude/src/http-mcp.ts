/**
 * Just enough of an MCP client over HTTP for replayed sessions in tests, which have no Claude
 * Code to connect to a server for them. It reads plain JSON answers only.
 */

export interface HttpServer {
  url: string
  headers?: Record<string, string>
}

export class NeedsAuth extends Error {}

export async function httpMcp(
  { url, headers }: HttpServer,
  method: 'initialize' | 'tools/list' | 'tools/call',
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params:
        method === 'initialize'
          ? {
              protocolVersion: '2025-06-18',
              capabilities: {},
              clientInfo: { name: 'replay', version: '1' },
            }
          : params,
    }),
  })
  if (response.status === 401) throw new NeedsAuth('The server asks to be signed in to.')
  if (!response.ok) throw new Error(`The server answered ${response.status}.`)
  const answer = (await response.json()) as {
    result?: Record<string, unknown>
    error?: { message: string }
  }
  if (!answer.result) throw new Error(answer.error?.message ?? 'The server answered nothing.')
  return answer.result
}
