import { describe, expect, it } from 'vitest'
import { nameCandidates, WORKSPACE_NAMES } from './names.ts'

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
})
