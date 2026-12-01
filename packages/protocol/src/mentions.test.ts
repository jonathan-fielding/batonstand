import { describe, expect, it } from 'vitest'
import {
  decodeTarget,
  displayMessage,
  formatExtensionMention,
  formatMention,
  MENTION,
  mentionLabel,
  parseExtensionMention,
} from './mentions.ts'

describe('file mentions', () => {
  it('keeps any path in one piece', () => {
    const path = 'app/(group)/50% done/a file.tsx'
    const mention = formatMention(path)
    expect(mention).toBe('@⟦a file.tsx⟧(app/%28group%29/50%25%20done/a%20file.tsx)')
    const [match] = [...`see ${mention}, please`.matchAll(MENTION)]
    expect(match?.[2]).toBe('a file.tsx')
    expect(decodeTarget(match?.[3] ?? '')).toBe(path)
  })

  it('names a file or folder by its last part', () => {
    expect(mentionLabel('src/util/')).toBe('util/')
    expect(mentionLabel('odd⟧name')).toBe('odd]name')
  })

  it('reads as the names in a message', () => {
    expect(
      displayMessage(`Fix ${formatMention('src/a.ts')} and #⟦Add login⟧(pull-request:4)`),
    ).toBe('Fix @a.ts and #Add login')
  })
})

describe('an extension’s mention', () => {
  const mention = { extension: 'b'.repeat(32), provider: 'acme.search', item: 'AB-1 (x): ⟦y⟧%' }

  it('keeps any item id through a message', () => {
    const stored = formatExtensionMention(mention, 'AB-1 ⟦y⟧\nmore')
    const [found] = [...stored.matchAll(MENTION)]
    expect(found?.[1]).toBe('#')
    expect(found?.[2]).toBe('AB-1 ⟦y] more')
    expect(parseExtensionMention(found?.[3] ?? '')).toEqual(mention)
    expect(displayMessage(`fix ${stored}`)).toBe('fix #AB-1 ⟦y] more')
  })

  it.each([
    'pull-request:3',
    `ext:${'b'.repeat(31)}:p:x`,
    `ext:${'b'.repeat(32)}:p`,
    `ext:${'b'.repeat(32)}:../p:x`,
    `ext:${'b'.repeat(32)}:p:%E0%A4%A`,
  ])('isn’t %s', (target) => {
    expect(parseExtensionMention(target)).toBeUndefined()
  })
})
