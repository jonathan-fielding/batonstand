import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { logUnhandledRejections, shutDown } from './shutdown.ts'

describe('shutDown', () => {
  it('runs every step in order, even after one fails', async () => {
    const ran: string[] = []
    const log = vi.fn()
    await shutDown(
      [
        ['first', async () => void ran.push('first')],
        [
          'second',
          async () => {
            ran.push('second')
            throw new Error('stuck')
          },
        ],
        ['third', () => Promise.resolve(ran.push('third'))],
      ],
      log,
    )
    expect(ran).toEqual(['first', 'second', 'third'])
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('[backend] stopping second:', expect.any(Error))
  })

  it('carries on after a step that throws before it returns a promise', async () => {
    const third = vi.fn(async () => {})
    await shutDown(
      [
        [
          'sync',
          () => {
            throw new Error('at once')
          },
        ],
        ['third', third],
      ],
      () => {},
    )
    expect(third).toHaveBeenCalled()
  })
})

describe('logUnhandledRejections', () => {
  it('logs the reason instead of leaving it to end the process', () => {
    const emitter = new EventEmitter()
    const log = vi.fn()
    logUnhandledRejections(emitter as unknown as NodeJS.Process, log)
    const reason = new Error('nobody caught me')
    emitter.emit('unhandledRejection', reason, Promise.resolve())
    expect(log).toHaveBeenCalledWith('[backend] unhandled rejection:', reason)
  })
})
