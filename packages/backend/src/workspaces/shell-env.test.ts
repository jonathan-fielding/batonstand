import { describe, expect, it } from 'vitest'
import { searchPath } from './shell-env.ts'

describe('searchPath', () => {
  it('puts the login shell’s folders first, then this process’s, then the usual ones', () => {
    expect(searchPath('/Users/me/bin:/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin')).toBe(
      '/Users/me/bin:/opt/homebrew/bin:/usr/bin:/bin:/opt/homebrew/sbin:/usr/local/bin',
    )
  })

  it('still finds Homebrew when the login shell told us nothing', () => {
    expect(searchPath(undefined, '/usr/bin:/bin')).toBe(
      '/usr/bin:/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin',
    )
    expect(searchPath(undefined, undefined)).toBe(
      '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin',
    )
  })
})
