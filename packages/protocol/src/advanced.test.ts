import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCROLLBACK,
  MAX_SCROLLBACK,
  MIN_SCROLLBACK,
  parseClaudeExecutable,
  parseScrollback,
} from './advanced.ts'

describe('parseScrollback', () => {
  it('uses the default when nothing usable is stored', () => {
    for (const value of [null, undefined, 'lots', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseScrollback(value)).toBe(DEFAULT_SCROLLBACK)
    }
  })

  it('keeps a number within the limits, whole', () => {
    expect(parseScrollback(2000.4)).toBe(2000)
    expect(parseScrollback(1)).toBe(MIN_SCROLLBACK)
    expect(parseScrollback(10_000_000)).toBe(MAX_SCROLLBACK)
  })
})

describe('parseClaudeExecutable', () => {
  it('returns a trimmed path, or nothing', () => {
    expect(parseClaudeExecutable('  /opt/claude ')).toBe('/opt/claude')
    expect(parseClaudeExecutable('   ')).toBeUndefined()
    expect(parseClaudeExecutable(5)).toBeUndefined()
  })
})
