import type { CommandResult, ProtocolErrorShape } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'

let app: RunningApp

beforeAll(async () => {
  app = await launchApp()
  await backendPid(app.page)
}, 30_000)

afterAll(async () => {
  await app?.close()
})

/** Runs `count` in the page and collects what arrives. */
const count = (from: number, to: number, intervalMs = 0) =>
  app.page.evaluate(
    ({ from, to, intervalMs }) =>
      new Promise<{ items: number[]; error?: ProtocolErrorShape }>((resolve) => {
        const items: number[] = []
        window.api.subscribe(
          'count',
          { from, to, intervalMs },
          { onItem: ({ n }) => items.push(n), onEnd: (error) => resolve({ items, error }) },
        )
      }),
    { from, to, intervalMs },
  )

describe('protocol, end to end in the packaged app', () => {
  it('is served from app:// with the fused, packaged build', async () => {
    expect(app.page.url()).toBe('app://batonstand/index.html')
  })

  it('round-trips ping', async () => {
    const before = Date.now()
    const result = await app.page.evaluate(() => window.api.invoke('ping', { message: 'hello' }))
    expect(result).toEqual({
      ok: true,
      value: { message: 'hello', receivedAt: expect.any(Number) },
    })
    const { receivedAt } = (result as Extract<CommandResult<{ receivedAt: number }>, { ok: true }>)
      .value
    expect(receivedAt).toBeGreaterThanOrEqual(before - 1000)
  })

  it('rejects invalid input in the renderer before it is sent', async () => {
    const result = await app.page.evaluate(() =>
      // @ts-expect-error deliberately wrong type
      window.api.invoke('ping', { message: 42 }),
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  })

  it('streams a count in order and ends it', async () => {
    const { items, error } = await count(1, 500)
    expect(error).toBeUndefined()
    expect(items).toEqual(Array.from({ length: 500 }, (_, i) => i + 1))
  })

  it('stops a stream on unsubscribe', async () => {
    const items = await app.page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const items: number[] = []
          const unsubscribe = window.api.subscribe(
            'count',
            { from: 0, to: 1000, intervalMs: 10 },
            {
              onItem: ({ n }) => {
                items.push(n)
                if (n === 3) {
                  unsubscribe()
                  setTimeout(() => resolve(items), 200)
                }
              },
              onEnd: () => items.push(-1),
            },
          )
        }),
    )
    expect(items).toEqual([0, 1, 2, 3])
  })

  it('ends an open stream with backend_unavailable when the backend crashes, then recovers', async () => {
    const pid = await backendPid(app.page)
    const pending = count(0, 1000, 20)
    // Long enough for some of it to have arrived, far short of all of it.
    await new Promise((resolve) => setTimeout(resolve, 500))
    process.kill(pid, 'SIGKILL')

    const { items, error } = await pending
    expect(error?.code).toBe('backend_unavailable')
    expect(items.length).toBeGreaterThan(0)
    expect(items).toEqual(Array.from({ length: items.length }, (_, i) => i))

    const restartedPid = await backendPid(app.page)
    expect(restartedPid).not.toBe(pid)
    const result = await app.page.evaluate(() => window.api.invoke('ping', { message: 'again' }))
    expect(result).toMatchObject({ ok: true, value: { message: 'again' } })
  })

  it('keeps working after the page reloads', async () => {
    await app.page.reload()
    await app.page.waitForFunction(() => 'api' in window)
    const result = await app.page.evaluate(() => window.api.invoke('ping', { message: 'reloaded' }))
    expect(result).toMatchObject({ ok: true, value: { message: 'reloaded' } })
    expect((await count(0, 9)).items).toHaveLength(10)
  })

  it('logged no relay or protocol errors', () => {
    expect(app.output()).not.toMatch(/\[relay\]|\[protocol\]|Rejected IPC/)
  })
})
