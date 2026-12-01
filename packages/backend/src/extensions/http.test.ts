import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { guardedFetch } from './http.ts'

/** Two servers on this Mac: one an extension is allowed, one it isn't. */
const seen: { server: string; method: string; path: string; auth?: string; body: string }[] = []
const servers: Server[] = []
let allowed = ''
let other = ''

async function serve(name: string): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    const url = new URL(request.url ?? '/', 'http://localhost')
    seen.push({
      server: name,
      method: request.method ?? '',
      path: url.pathname,
      auth: request.headers.authorization,
      body,
    })
    const to = url.searchParams.get('to')
    if (url.pathname === '/loop') response.writeHead(302, { location: '/loop' }).end()
    else if (to) {
      response.writeHead(Number(url.searchParams.get('status') ?? 302), { location: to }).end()
    } else if (url.pathname === '/huge') response.end(Buffer.alloc(11 * 1024 * 1024))
    else response.writeHead(201, { 'x-from': name }).end(`hello from ${name}`)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeAll(async () => {
  allowed = await serve('allowed')
  other = await serve('other')
})
beforeEach(() => {
  seen.length = 0
})
afterAll(() => {
  for (const server of servers) server.close()
})

const request = (url: string, more: { method?: string; body?: string } = {}) => ({
  url,
  headers: { authorization: 'Bearer secret' },
  ...more,
})

describe('requests an extension makes', () => {
  it('makes none without the network permission', async () => {
    await expect(guardedFetch([], request(allowed))).rejects.toThrow(/no network permission/)
    expect(seen).toEqual([])
  })

  it('answers from an allowed address', async () => {
    const answer = await guardedFetch([allowed], request(`${allowed}/a`))
    expect(answer.status).toBe(201)
    expect(new TextDecoder().decode(answer.body)).toBe('hello from allowed')
    expect(Object.fromEntries(answer.headers)['x-from']).toBe('allowed')
  })

  it('asks nothing of an address that isn’t allowed', async () => {
    await expect(guardedFetch([allowed], request(other))).rejects.toThrow(
      `isn’t allowed to connect to ${other}`,
    )
    expect(seen).toEqual([])
  })

  it('follows no redirect out of what’s allowed', async () => {
    const url = `${allowed}/go?to=${encodeURIComponent(`${other}/there`)}`
    await expect(guardedFetch([allowed], request(url))).rejects.toThrow(/isn’t allowed/)
    expect(seen.map((one) => one.server)).toEqual(['allowed'])
  })

  it('leaves credentials behind when a redirect changes origin', async () => {
    const url = `${allowed}/go?to=${encodeURIComponent(`${other}/there`)}`
    const answer = await guardedFetch([allowed, other], request(url))
    expect(answer.url).toBe(`${other}/there`)
    expect(seen.map((one) => one.auth)).toEqual(['Bearer secret', undefined])
  })

  it.each([
    [303, 'GET', ''],
    [302, 'GET', ''],
    [307, 'POST', 'data'],
  ])('after a %i, a POST goes on as %s', async (status, method, body) => {
    const url = `${allowed}/go?status=${status}&to=%2Fnext`
    await guardedFetch([allowed], request(url, { method: 'post', body: 'data' }))
    expect(seen[1]).toMatchObject({ method, body, path: '/next', auth: 'Bearer secret' })
  })

  it('gives up on a loop, and on an answer that’s too big', async () => {
    await expect(guardedFetch([allowed], request(`${allowed}/loop`))).rejects.toThrow(
      /too many times/,
    )
    expect(seen).toHaveLength(6)
    await expect(guardedFetch([allowed], request(`${allowed}/huge`))).rejects.toThrow(/10 MB/)
  })
})
