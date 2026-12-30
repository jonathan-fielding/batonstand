import { describe, expect, it } from 'vitest'
import {
  hashQuery,
  isLongPaste,
  mentionItems,
  mentionQuery,
  messageText,
  textToDoc,
} from './text.ts'

describe('composer text', () => {
  it('turns a draft into one paragraph per line, blank lines included', () => {
    expect(textToDoc('a\n\nb')).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'a' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: 'b' }] },
      ],
    })
  })

  it('sends a draft without leading or trailing blank lines', () => {
    expect(messageText('\n\n  hello\n\nworld\n\n')).toBe('  hello\n\nworld')
    expect(messageText('\n \n')).toBe('')
  })
})

describe('mentions in the composer', () => {
  it('turns saved file mentions back into chips, leaving other mentions as text', () => {
    const [paragraph] =
      textToDoc('see @⟦a file.ts⟧(src/a%20file.ts) and @⟦Sam⟧(user:1)!').content ?? []
    expect(paragraph?.content).toEqual([
      { type: 'text', text: 'see ' },
      { type: 'mention', attrs: { path: 'src/a file.ts', label: 'a file.ts' } },
      { type: 'text', text: ' and @⟦Sam⟧(user:1)!' },
    ])
  })

  it('knows when an @ is being typed', () => {
    expect(mentionQuery('@')).toBe('')
    expect(mentionQuery('look at @src/but')).toBe('src/but')
    expect(mentionQuery('(@a')).toBe('a')
    expect(mentionQuery('me@example')).toBeUndefined()
    expect(mentionQuery('@done and more')).toBeUndefined()
  })

  it('makes a file of a very long paste', () => {
    expect(isLongPaste('x'.repeat(5000))).toBe(false)
    expect(isLongPaste('x'.repeat(5001))).toBe(true)
    expect(isLongPaste('x\n'.repeat(90))).toBe(false)
    expect(isLongPaste('x\n'.repeat(91))).toBe(true)
  })

  it('turns a template’s mention back into a chip', () => {
    expect(textToDoc('@⟦Diagram⟧(artifact:diagram)').content?.[0]?.content).toEqual([
      { type: 'mention', attrs: { path: 'artifact:diagram', label: 'Diagram' } },
    ])
  })

  it('keeps an extension’s mention as a chip, with its target as written', () => {
    const target = `ext:${'a'.repeat(32)}:acme.search:AB%2D1%20%28x%29`
    expect(textToDoc(`fix #⟦AB-1⟧(${target})`).content?.[0]?.content).toEqual([
      { type: 'text', text: 'fix ' },
      { type: 'mention', attrs: { path: target, label: 'AB-1' } },
    ])
    // A pull request's stays as written.
    expect(textToDoc('#⟦Fix⟧(pull-request:3)').content?.[0]?.content).toEqual([
      { type: 'text', text: '#⟦Fix⟧(pull-request:3)' },
    ])
  })

  it('knows when a # and something after it are being typed', () => {
    expect(hashQuery('#')).toBeUndefined()
    expect(hashQuery('# Heading')).toBeUndefined()
    expect(hashQuery('see #AB-1')).toBe('AB-1')
    expect(hashQuery('C#sharp')).toBeUndefined()
    expect(hashQuery('##x')).toBeUndefined()
  })

  it('lists templates before the files when a word of their name begins as typed', () => {
    const templates = ['Diagram', 'Sequence diagram', 'Slideshow'].map((name) => ({
      id: name,
      name,
      description: '',
    }))
    const files = [{ path: 'dia.ts', indices: [] }]
    const names = (query: string) =>
      mentionItems(query, files, templates).flatMap((item) => {
        if (item.kind === 'extension' || item.kind === 'repository') return []
        return [item.kind === 'file' ? item.file.path : item.template.name]
      })
    expect(names('')).toEqual(['dia.ts', 'Diagram', 'Sequence diagram', 'Slideshow'])
    expect(names('dia')).toEqual(['Diagram', 'Sequence diagram', 'dia.ts'])
    // Only inside a word: after the files.
    expect(names('show')).toEqual(['dia.ts', 'Slideshow'])
  })

  it('lists repositories whose names hold what is typed, before the files', () => {
    const repositories = [
      { id: 'r1', name: 'billing-api' },
      { id: 'r2', name: 'design-tokens' },
    ]
    const kinds = (query: string) =>
      mentionItems(query, [{ path: 'src/billing.ts', indices: [] }], [], repositories).map(
        (item) => (item.kind === 'repository' ? `repo:${item.repository.name}` : item.kind),
      )
    expect(kinds('bill')).toEqual(['repo:billing-api', 'file'])
    expect(kinds('TOK')).toEqual(['repo:design-tokens', 'file'])
    // An `@` alone is for files.
    expect(kinds('')).toEqual(['file'])
  })
})
