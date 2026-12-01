import { describe, expect, it } from 'vitest'
import { placeAnchor, takeAnchor } from './anchor.ts'
import { reviewDocument } from './attachment.ts'

const file = [
  'function add(a, b) {',
  '  return a + b',
  '}',
  '',
  'function sub(a, b) {',
  '  return a - b',
  '}',
]
const anchor = (startLine: number, endLine = startLine, lines = file) => {
  const taken = takeAnchor(lines, { startLine, endLine })
  if (!taken) throw new Error('no such lines')
  return taken
}

describe('finding a comment’s lines again', () => {
  it('remembers the lines and those around them, if they exist', () => {
    expect(anchor(2)).toEqual({
      startLine: 2,
      endLine: 2,
      code: ['  return a + b'],
      contextBefore: ['function add(a, b) {'],
      contextAfter: ['}', '', 'function sub(a, b) {'],
    })
    expect(takeAnchor(file, { startLine: 7, endLine: 8 })).toBeUndefined()
    expect(takeAnchor(file, { startLine: 0, endLine: 1 })).toBeUndefined()
  })

  it('stays put, or follows the lines when text is added above', () => {
    expect(placeAnchor(file, anchor(5, 6))).toEqual({ startLine: 5, endLine: 6 })
    expect(placeAnchor(['// new', '// more', ...file], anchor(5, 6))).toEqual({
      startLine: 7,
      endLine: 8,
    })
  })

  it('is outdated once the lines change or go', () => {
    const changed = file.map((line) => line.replace('a - b', 'a - b - 0'))
    expect(placeAnchor(changed, anchor(6))).toBeUndefined()
    expect(placeAnchor(file.slice(0, 3), anchor(6))).toBeUndefined()
    expect(placeAnchor(undefined, anchor(6))).toBeUndefined()
  })

  it('tells repeated lines apart by their neighbours', () => {
    // The second function’s `}` stays the commented one when the first moves.
    expect(placeAnchor(['', '', ...file], anchor(7))).toEqual({ startLine: 9, endLine: 9 })
    // Its neighbours gone, a lone brace elsewhere isn’t taken for it.
    expect(placeAnchor(['x', 'y', '}'], anchor(7))).toBeUndefined()
    // A distinctive line is found even with new neighbours.
    expect(placeAnchor(['x', '  return a - b', 'y'], anchor(6))).toEqual({
      startLine: 2,
      endLine: 2,
    })
  })
})

describe('the review attachment', () => {
  it('writes each thread with its lines, comment and replies', () => {
    const text = reviewDocument([
      {
        path: 'src/add.js',
        side: 'new',
        startLine: 2,
        endLine: 2,
        outdated: false,
        code: ['  return a + b\r'],
        comments: [
          {
            body: 'Check the types.\n\n```suggestion\n  return Number(a) + Number(b)\n```',
            author: 'user',
          },
          { body: 'Also negatives.', author: 'agent' },
        ],
      },
      {
        path: 'README.md',
        side: 'old',
        startLine: 3,
        endLine: 5,
        outdated: true,
        code: ['```sh', 'make', '```'],
        comments: [{ body: 'Why remove this?', author: 'user' }],
      },
    ])
    expect(text).toBe(`# Review comments

The user left these comments on this workspace’s changes. Each shows the lines it is about, then the comment, then any replies. A block marked \`suggestion\` is the text the user proposes in place of those lines. Comments marked as written by the agent are its own, from earlier.

## src/add.js, line 2

\`\`\`
  return a + b
\`\`\`

Check the types.

\`\`\`suggestion
  return Number(a) + Number(b)
\`\`\`

Reply:

(Written by the agent.)

Also negatives.

## README.md, lines 3–5 (removed code, numbered as before the change; outdated: this code has changed since)

\`\`\`\`
\`\`\`sh
make
\`\`\`
\`\`\`\`

Why remove this?
`)
  })
})
