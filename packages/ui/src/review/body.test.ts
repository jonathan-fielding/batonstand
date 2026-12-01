import { describe, expect, it } from 'vitest'
import { bodyParts, suggestionBlock, summaryOf } from './body.ts'

describe('a review comment’s text', () => {
  it('splits out suggestions', () => {
    const body = 'Use a number.\n\n```suggestion\n  return Number(a)\n\n```\nThanks.'
    expect(bodyParts(body)).toEqual([
      { kind: 'text', text: 'Use a number.' },
      { kind: 'suggestion', lines: ['  return Number(a)', ''] },
      { kind: 'text', text: 'Thanks.' },
    ])
  })

  it('takes an empty suggestion as removing the lines, and a blank line as one line', () => {
    expect(bodyParts('```suggestion\n```')).toEqual([{ kind: 'suggestion', lines: [] }])
    expect(bodyParts('```suggestion\n\n```')).toEqual([{ kind: 'suggestion', lines: [''] }])
    expect(bodyParts('```suggestion\n```\n\nand more\n```\ncode\n```')).toEqual([
      { kind: 'suggestion', lines: [] },
      { kind: 'text', text: 'and more\n```\ncode\n```' },
    ])
  })

  it('leaves other code blocks, and an unclosed one, as text', () => {
    expect(bodyParts('```ts\nconst x = 1\n```')).toEqual([
      { kind: 'text', text: '```ts\nconst x = 1\n```' },
    ])
    expect(bodyParts('```suggestion\nconst x')).toEqual([
      { kind: 'text', text: '```suggestion\nconst x' },
    ])
  })

  it('sums up a comment without the suggestion’s markup', () => {
    expect(summaryOf('Name it.\n\n```suggestion\nx\n```')).toBe('Name it.')
    expect(summaryOf('```suggestion\nx\n```')).toBe('Suggested change')
  })

  it('writes a block whose fence the code can’t close', () => {
    const lines = ['```sh', 'make', '```\r']
    const block = suggestionBlock(lines)
    expect(block).toBe('````suggestion\n```sh\nmake\n```\n````')
    expect(bodyParts(block)).toEqual([{ kind: 'suggestion', lines: ['```sh', 'make', '```'] }])
  })
})
