import { isBranchPrefix } from '@batonstand/protocol'
import { afterAll, describe, expect, it } from 'vitest'
import { git } from './git.ts'
import { fixtureDir } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

describe('branch prefixes', () => {
  it.each([
    'alex/',
    'alex-',
    'a/b/',
    'feature_',
    'ünï/',
    'a./',
    'x.lock',
    'a b/',
    'a~',
    'a^',
    'a:',
    'a?',
    'a*',
    'a[',
    'a\\',
    'a..b/',
    'a@{',
    '-a',
    '/a',
    'a//',
    '.a/',
    'a/.b',
    'x.lock/',
    'a\t',
  ])('agrees with git about %j', async (prefix) => {
    const check = await git(dir.root, ['check-ref-format', '--branch', `${prefix}x`])
    expect(isBranchPrefix(prefix)).toBe(check.ok)
  })

  it('accepts none', () => {
    expect(isBranchPrefix('')).toBe(true)
  })
})
