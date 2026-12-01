import { describe, expect, it } from 'vitest'
import { isSameOrigin, opensInBrowser, originOf } from './origin.ts'

describe('originOf', () => {
  it('handles the app:// scheme, where URL.origin is "null"', () => {
    expect(new URL('app://batonstand/index.html').origin).toBe('null')
    expect(originOf('app://batonstand/index.html')).toBe('app://batonstand')
  })

  it('keeps the port for the dev server', () => {
    expect(originOf('http://localhost:5173/src/main.tsx')).toBe('http://localhost:5173')
  })

  it('returns undefined for URLs without a host or that fail to parse', () => {
    expect(originOf('about:blank')).toBeUndefined()
    expect(originOf('data:text/html,hi')).toBeUndefined()
    expect(originOf('not a url')).toBeUndefined()
  })
})

describe('isSameOrigin', () => {
  it('matches only the exact scheme and host', () => {
    expect(isSameOrigin('app://batonstand/a/b', 'app://batonstand')).toBe(true)
    expect(isSameOrigin('app://other/index.html', 'app://batonstand')).toBe(false)
    expect(isSameOrigin('https://batonstand/', 'app://batonstand')).toBe(false)
    expect(isSameOrigin('http://localhost:5174/', 'http://localhost:5173')).toBe(false)
    expect(isSameOrigin('about:blank', 'app://batonstand')).toBe(false)
    expect(isSameOrigin(undefined, 'app://batonstand')).toBe(false)
  })
})

describe('links handed to the browser', () => {
  it.each([
    'https://example.com/a',
    'http://localhost:5173/',
    'http://127.0.0.1:3000',
    'http://[::1]:8080/x',
  ])('opens %s', (url) => {
    expect(opensInBrowser(url)).toBe(true)
  })

  it.each([
    'http://example.com/',
    'http://localhost.example.com/',
    'http://localhost@example.com/',
    'file:///etc/passwd',
    'about:blank',
    'vscode://open',
    'not a url',
  ])('doesn’t open %s', (url) => {
    expect(opensInBrowser(url)).toBe(false)
  })
})
