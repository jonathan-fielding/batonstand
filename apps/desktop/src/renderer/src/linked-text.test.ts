import { describe, expect, it } from 'vitest'
import { linkPieces } from './linked-text.ts'

describe('addresses in plain text', () => {
  it('are found, with the text around them kept', () => {
    expect(
      linkPieces(
        'Make a token at https://github.com/settings/tokens/new?scopes=project,repo,read:org&description=Batonstand%20GitHub%20Projects — that page has the scopes.',
      ),
    ).toEqual([
      { text: 'Make a token at ' },
      {
        url: 'https://github.com/settings/tokens/new?scopes=project,repo,read:org&description=Batonstand%20GitHub%20Projects',
      },
      { text: ' — that page has the scopes.' },
    ])
  })

  it('leave out what ends a sentence or wraps them', () => {
    expect(linkPieces('See https://example.com/a.')).toEqual([
      { text: 'See ' },
      { url: 'https://example.com/a' },
      { text: '.' },
    ])
    expect(linkPieces('(see https://example.com/a), then “https://example.com/b”')).toEqual([
      { text: '(see ' },
      { url: 'https://example.com/a' },
      { text: '), then “' },
      { url: 'https://example.com/b' },
      { text: '”' },
    ])
    // A bracket the address opened is its own.
    expect(linkPieces('https://en.wikipedia.org/wiki/Kanban_(development).')).toEqual([
      { url: 'https://en.wikipedia.org/wiki/Kanban_(development)' },
      { text: '.' },
    ])
  })

  it('are only https', () => {
    expect(linkPieces('http://example.com javascript:alert(1) file:///etc')).toEqual([
      { text: 'http://example.com javascript:alert(1) file:///etc' },
    ])
    expect(linkPieces('https:// alone')).toEqual([{ text: 'https:// alone' }])
    expect(linkPieces('')).toEqual([])
  })
})
