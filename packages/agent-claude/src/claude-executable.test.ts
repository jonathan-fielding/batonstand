import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findInstalledClaude } from './claude-executable.ts'

const root = mkdtempSync(join(tmpdir(), 'baton-claude-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function fakeClaude(dir: string, executable = true): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'claude')
  writeFileSync(path, '#!/bin/sh\n')
  chmodSync(path, executable ? 0o755 : 0o644)
  return path
}

describe('findInstalledClaude', () => {
  it('takes the first executable claude on the PATH', () => {
    fakeClaude(join(root, 'not-executable'), false)
    const expected = fakeClaude(join(root, 'bin'))
    fakeClaude(join(root, 'later'))
    const PATH = [
      '/nonexistent',
      join(root, 'not-executable'),
      join(root, 'bin'),
      join(root, 'later'),
    ].join(':')
    expect(findInstalledClaude({ PATH }, join(root, 'home'))).toBe(expected)
  })

  it('falls back to the installer’s location in the home folder', () => {
    const home = join(root, 'home-2')
    const expected = fakeClaude(join(home, '.local/bin'))
    expect(findInstalledClaude({ PATH: '/nonexistent' }, home)).toBe(expected)
  })

  it('is undefined when Claude Code isn’t installed anywhere it looks', () => {
    // Uses a PATH and home with nothing in them; the absolute fallbacks may exist on a dev machine.
    const found = findInstalledClaude({ PATH: '' }, join(root, 'empty-home'))
    expect(
      found === undefined || found.startsWith('/opt/homebrew') || found.startsWith('/usr/local'),
    ).toBe(true)
  })
})
