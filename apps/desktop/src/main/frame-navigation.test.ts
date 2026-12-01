import { describe, expect, it } from 'vitest'
import { frameMayGo } from './frame-navigation.ts'

const ONE = 'baton-ext://aaaa/index.html?page=one'
const TWO = 'baton-ext://bbbb/index.html?page=two'
const ARTIFACT = 'artifact://abc/1'

describe('where a frame may go', () => {
  it('lets the app put an artifact or an extension’s page in a frame', () => {
    expect(frameMayGo(ONE, '', true)).toBe(true)
    expect(frameMayGo(ARTIFACT, 'about:blank', true)).toBe(true)
    expect(frameMayGo('https://example.com', '', true)).toBe(false)
  })

  it('keeps an extension’s page within its own extension', () => {
    expect(frameMayGo('baton-ext://aaaa/more.html', ONE, false)).toBe(true)
    expect(frameMayGo(TWO, ONE, false)).toBe(false)
    expect(frameMayGo(ARTIFACT, ONE, false)).toBe(false)
    expect(frameMayGo('https://example.com/?secret', ONE, false)).toBe(false)
  })

  it('keeps an artifact among artifacts', () => {
    expect(frameMayGo('artifact://abc/2', ARTIFACT, false)).toBe(true)
    expect(frameMayGo(ONE, ARTIFACT, false)).toBe(false)
    expect(frameMayGo('https://example.com', ARTIFACT, false)).toBe(false)
    expect(frameMayGo('not an address', ARTIFACT, false)).toBe(false)
  })
})
