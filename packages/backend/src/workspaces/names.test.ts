import { describe, expect, it } from 'vitest'
import { nameCandidates, shownName, WORKSPACE_NAMES } from './names.ts'

const take = (iterator: Iterator<string>, n: number) =>
  Array.from({ length: n }, () => iterator.next().value as string)

describe('workspace names', () => {
  it('are unique, lowercase and safe in folder and branch names', () => {
    expect(new Set(WORKSPACE_NAMES).size).toBe(WORKSPACE_NAMES.length)
    for (const name of WORKSPACE_NAMES) expect(name).toMatch(/^[a-z]+$/)
  })

  it('skip taken names, then number them once every word is used', () => {
    const taken = new Set(WORKSPACE_NAMES.filter((name) => name !== 'oak'))
    const candidates = nameCandidates(taken)
    expect(take(candidates, 3)).toEqual([
      'oak',
      expect.stringMatching(/^[a-z]+-2$/),
      expect.stringMatching(/^[a-z]+-2$/),
    ])
  })

  it('come in a random order', () => {
    const first = (random: () => number) => nameCandidates(new Set(), random).next().value
    expect(first(() => 0)).not.toBe(first(() => 0.999))
  })

  it('are shown as the branch once it differs, unless someone chose them', () => {
    expect(shownName({ name: 'oak', branch: 'alex/oak' })).toBe('oak')
    expect(shownName({ name: 'oak', branch: 'alex/add-cart' })).toBe('add-cart')
    expect(shownName({ name: 'oak-2', branch: 'add-cart' })).toBe('add-cart')
    expect(shownName({ name: 'AB-1', branch: 'jira/AB-1-fix-sign-in' })).toBe('AB-1')
    // A name the user gave wins over both.
    expect(shownName({ name: 'oak', title: 'Checkout', branch: 'add-cart' })).toBe('Checkout')
    expect(shownName({ name: 'oak', title: null, branch: 'add-cart' })).toBe('add-cart')
  })
})
