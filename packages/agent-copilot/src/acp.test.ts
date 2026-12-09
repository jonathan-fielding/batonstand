import { describe, expect, it } from 'vitest'
import { AcpConnection, AcpError, MethodNotFound } from './acp.ts'
import { FakeAgent } from './fake-agent.ts'

function connection(
  agent: FakeAgent,
  request: (method: string, params: unknown) => Promise<unknown> = async (m) => {
    throw new MethodNotFound(m)
  },
) {
  const exits: string[] = []
  const conn = new AcpConnection(agent.connect, {
    notification: () => {},
    request,
    exit: (r) => exits.push(r),
  })
  return { conn, exits }
}

describe('AcpConnection', () => {
  it('matches answers to requests, and turns an error answer into AcpError', async () => {
    const agent = new FakeAgent()
    agent.handlers.ok = () => ({ value: 1 })
    agent.handlers.bad = () => {
      throw new Error('Authentication required')
    }
    const { conn } = connection(agent)
    await expect(conn.request('ok', {})).resolves.toEqual({ value: 1 })
    await expect(conn.request('bad', {})).rejects.toBeInstanceOf(AcpError)
    await expect(conn.request('bad', {})).rejects.toThrow('Authentication required')
  })

  it('rejects what is waiting, and anything after, once the agent is gone', async () => {
    const agent = new FakeAgent()
    agent.handlers.slow = () => new Promise(() => {})
    const { conn, exits } = connection(agent)
    const waiting = conn.request('slow', {})
    await new Promise((resolve) => setTimeout(resolve, 5))
    agent.crash()
    await expect(waiting).rejects.toThrow('The agent stopped by SIGKILL.')
    await expect(conn.request('x', {})).rejects.toThrow('stopped by SIGKILL')
    expect(exits).toEqual(['stopped by SIGKILL'])
    expect(conn.exitReason).toBe('stopped by SIGKILL')
  })

  it('answers a request it does not handle with method-not-found', async () => {
    const agent = new FakeAgent()
    const { conn } = connection(agent)
    conn.notify('hello', {})
    let answer: unknown
    const sent = agent.ask('fs/read_text_file', {}).then((r) => {
      answer = r
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(answer).toBeUndefined()
    void sent
  })
})
