import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findInstalledCopilot } from './copilot-executable.ts'

const program = (path: string, mode = 0o755) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '#!/bin/sh\n')
  chmodSync(path, mode)
  return path
}

describe('findInstalledCopilot', () => {
  it('finds copilot on the PATH first', () => {
    const home = mkdtempSync(join(tmpdir(), 'home-'))
    const bin = mkdtempSync(join(tmpdir(), 'bin-'))
    program(join(home, '.local/share/gh/copilot/copilot'))
    const onPath = program(join(bin, 'copilot'))
    expect(findInstalledCopilot({ PATH: bin }, home)).toBe(onPath)
  })

  it('finds the copy `gh copilot` downloaded when it is not on the PATH', () => {
    const home = mkdtempSync(join(tmpdir(), 'home-'))
    const downloaded = program(join(home, '.local/share/gh/copilot/copilot'))
    expect(findInstalledCopilot({ PATH: '/nonexistent' }, home)).toBe(downloaded)
  })

  it('skips a file that can’t be run, and is undefined when there is none', () => {
    const home = mkdtempSync(join(tmpdir(), 'home-'))
    program(join(home, '.local/share/gh/copilot/copilot'), 0o644)
    expect(findInstalledCopilot({ PATH: '/nonexistent' }, home)).toBeUndefined()
  })
})
