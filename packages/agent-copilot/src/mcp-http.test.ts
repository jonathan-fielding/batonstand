import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { type HttpTool, serveTools, type ToolEndpoint } from './mcp-http.ts'

let endpoint: ToolEndpoint | undefined
afterEach(async () => {
  await endpoint?.close()
  endpoint = undefined
})

// biome-ignore lint/suspicious/noExplicitAny: answers are checked by shape
type Reply = { result: any; error: any }

async function rpc(
  url: string,
  token: string | undefined,
  body: unknown,
): Promise<{ status: number; json: Reply }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  })
  return {
    status: response.status,
    json: (response.status === 200 ? await response.json() : undefined) as Reply,
  }
}

const tools: HttpTool[] = [
  {
    name: 'echo',
    description: 'Echoes.',
    input: { text: z.string() },
    readOnly: true,
    run: async (input: Record<string, unknown>) => `you said ${String(input.text)}`,
  },
  {
    name: 'boom',
    description: 'Fails.',
    input: {},
    run: async () => {
      throw new Error('it broke')
    },
  },
]

describe('serveTools', () => {
  it('refuses a caller without the token', async () => {
    endpoint = await serveTools('s', tools)
    expect(
      (await rpc(endpoint.url, undefined, { jsonrpc: '2.0', id: 1, method: 'ping' })).status,
    ).toBe(401)
    expect(
      (await rpc(endpoint.url, 'wrong', { jsonrpc: '2.0', id: 1, method: 'ping' })).status,
    ).toBe(401)
  })

  it('initializes, lists tools with their schemas, and calls them', async () => {
    endpoint = await serveTools('s', tools)
    const { url, token } = endpoint
    const init = await rpc(url, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    })
    expect(init.json.result).toMatchObject({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 's' },
    })
    expect(
      (await rpc(url, token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status,
    ).toBe(202)
    const list = await rpc(url, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(list.json.result.tools[0]).toMatchObject({
      name: 'echo',
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    })
    const ok = await rpc(url, token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'echo', arguments: { text: 'hi' } },
    })
    expect(ok.json.result).toEqual({ content: [{ type: 'text', text: 'you said hi' }] })
  })

  it('answers a bad input or a throwing tool as an error result the agent can read', async () => {
    endpoint = await serveTools('s', tools)
    const { url, token } = endpoint
    const bad = await rpc(url, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: {} },
    })
    expect(bad.json.result.isError).toBe(true)
    const boom = await rpc(url, token, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'boom' },
    })
    expect(boom.json.result).toEqual({
      content: [{ type: 'text', text: 'it broke' }],
      isError: true,
    })
    const unknown = await rpc(url, token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'nope' },
    })
    expect(unknown.json.error.code).toBe(-32602)
  })
})
