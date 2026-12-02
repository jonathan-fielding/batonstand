import { describe, expect, it } from 'vitest'
import { pageMatches } from './settings-search.ts'

const page = {
  title: 'Advanced',
  description: 'Where Claude Code is run from.',
  keywords: 'terminal scrollback history',
}

describe('pageMatches', () => {
  it('finds a page by its title, description or keywords', () => {
    expect(pageMatches(page, 'advanced')).toBe(true)
    expect(pageMatches(page, 'claude')).toBe(true)
    expect(pageMatches(page, 'scrollback')).toBe(true)
  })

  it('ignores case and needs every word', () => {
    expect(pageMatches(page, 'TERMINAL History')).toBe(true)
    expect(pageMatches(page, 'terminal sound')).toBe(false)
  })

  it('matches everything while nothing is typed', () => {
    expect(pageMatches(page, '  ')).toBe(true)
  })
})
