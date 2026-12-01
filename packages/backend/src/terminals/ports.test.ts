import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { familyOf, listeningPorts, localPorts } from './ports.ts'

describe('finding the local servers of terminals', () => {
  it('follows process groups and children, however they’re listed', () => {
    const ps = [
      '  30   20   10', // a grandchild, listed first
      '  10    1   10',
      '  20   10   10',
      '  40    1   10', // left in the group by a parent that ended
      '  50   30   50', // started in a group of its own
      '  60    1   60',
    ].join('\n')
    expect(familyOf(ps, [10]).sort()).toEqual([10, 20, 30, 40, 50])
  })

  it('keeps the ports a browser can reach as localhost', () => {
    const lsof = [
      'p10',
      'f3',
      'n*:5173',
      'n127.0.0.1:3000',
      'n[::1]:3000',
      'n[::]:8080',
      'n192.168.1.4:9000',
    ].join('\n')
    expect(localPorts(lsof)).toEqual([3000, 5173, 8080])
  })

  it('finds a server a shell started', async () => {
    const port = 40_000 + (process.pid % 10_000)
    const shell = spawn('/bin/sh', ['-c', `/usr/bin/nc -lk 127.0.0.1 ${port} & wait`], {
      detached: true,
    })
    try {
      await expect
        .poll(() => listeningPorts([shell.pid as number]), { timeout: 10_000 })
        .toEqual([port])
    } finally {
      process.kill(-(shell.pid as number), 'SIGKILL')
    }
    expect(await listeningPorts([])).toEqual([])
  })
})
