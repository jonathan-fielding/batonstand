import { describe, expect, it } from 'vitest'
import { git } from './git.ts'

describe('git', () => {
  it('survives git exiting before it reads its input', async () => {
    // Many quick runs: some exit before stdin is closed, which used to throw EPIPE.
    const results = await Promise.all(
      Array.from({ length: 50 }, () => git('/', ['--version'], { input: 'x'.repeat(256 * 1024) })),
    )
    expect(results.every((result) => result.ok && result.stdout.startsWith('git version'))).toBe(
      true,
    )
  })

  it('reports a failure without throwing', async () => {
    const result = await git('/nonexistent-folder', ['status'])
    expect(result).toMatchObject({ ok: false })
    expect(result.code).not.toBe(0)
  })
})
