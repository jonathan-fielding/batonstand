import { describe, expect, it, vi } from 'vitest'
import { typedMatches } from './typed.ts'

const KEY = '[A-Z][A-Z0-9]+-\\d+'

describe('what a mention’s pattern finds in a message', () => {
  it.each([
    ['Fix AB-1 and CD2-30.', ['AB-1', 'CD2-30']],
    ['(AB-1), #AB-2: "AB-3"\nAB-4', ['AB-1', 'AB-2', 'AB-3', 'AB-4']],
    ['https://acme.atlassian.net/browse/AB-1', ['AB-1']],
    ['AB-1 again: AB-1', ['AB-1']],
    ['xAB-1 AB-1x my_AB-1 AB-1-2 ab-1', []],
  ])('in %j', (text, found) => {
    expect(typedMatches(KEY, text)).toEqual(found)
  })

  it('takes no match that holds a space, or is very long', () => {
    // A pattern asking for everything gets single words, never a sentence.
    expect(typedMatches('.+', 'my password is here')).toEqual([])
    expect(typedMatches('\\S+', 'two words')).toEqual(['two', 'words'])
    expect(typedMatches('a+', 'a'.repeat(101))).toEqual([])
  })

  it('gives up on a pattern that takes forever', () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const started = Date.now()
    expect(typedMatches('(a+)+b', 'a'.repeat(80))).toEqual([])
    expect(Date.now() - started).toBeLessThan(2000)
    expect(warned).toHaveBeenCalled()
    // And the next search works.
    expect(typedMatches(KEY, 'AB-1')).toEqual(['AB-1'])
    warned.mockRestore()
  })
})
