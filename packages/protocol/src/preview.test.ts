import { describe, expect, it } from 'vitest'
import { PreviewUrl, previewAddress, previewAllows, siteElsewhere, withPort } from './preview.ts'

describe('a typed preview address', () => {
  it('reads ports and hosts without a scheme', () => {
    expect(previewAddress('3000')).toBe('http://localhost:3000/')
    expect(previewAddress(':5173/docs?q=1')).toBe('http://localhost:5173/docs?q=1')
    expect(previewAddress(' localhost:3000/a ')).toBe('http://localhost:3000/a')
    expect(previewAddress('app.localhost:8080')).toBe('http://app.localhost:8080/')
    expect(previewAddress('127.0.0.1:80')).toBe('http://127.0.0.1/')
    expect(previewAddress('[::1]:4000')).toBe('http://[::1]:4000/')
    expect(previewAddress('0.0.0.0:3000')).toBe('http://localhost:3000/')
    expect(previewAddress('staging.example.com/x')).toBe('https://staging.example.com/x')
    expect(previewAddress('http://staging.example.com')).toBe('http://staging.example.com/')
  })

  it('refuses what isn’t a web address', () => {
    for (const typed of [
      '',
      'two words',
      '99999',
      'file:///etc/passwd',
      'javascript://%0aalert(1)',
      'data:text/html,hi',
      'ftp://localhost',
      'https://user:secret@example.com',
      'localhost@example.com',
    ]) {
      expect(previewAddress(typed), typed).toBeUndefined()
    }
  })
})

describe('what the preview may show', () => {
  it('always shows this Mac', () => {
    for (const url of [
      'http://localhost:3000',
      'https://localhost',
      'http://api.localhost:1',
      'http://127.1.2.3',
      'http://[::1]:9',
      'blob:http://localhost:3000/0b7c',
    ]) {
      expect(previewAllows(url, []), url).toBe(true)
    }
  })

  it('shows other sites only when listed, and only that site', () => {
    const listed = ['https://login.example.com/start', 'staging.example.com:8443']
    expect(previewAllows('https://login.example.com/callback?x=1', listed)).toBe(true)
    expect(previewAllows('https://staging.example.com:8443/', listed)).toBe(true)
    for (const url of [
      'http://login.example.com/',
      'https://example.com/',
      'https://login.example.com.evil.test/',
      'https://evil.test/?https://login.example.com',
      'https://staging.example.com/',
      'https://localhost.evil.test/',
      'http://127.0.0.1.evil.test/',
      'blob:https://evil.test/0b7c',
      'file:///etc/passwd',
      'app://batonstand/index.html',
      'about:blank',
    ]) {
      expect(previewAllows(url, listed), url).toBe(false)
    }
  })

  it('names the site of an address elsewhere', () => {
    expect(siteElsewhere('https://staging.example.com:8443/a?b')).toBe(
      'https://staging.example.com:8443',
    )
    expect(siteElsewhere('blob:https://staging.example.com/0b7c')).toBe(
      'https://staging.example.com',
    )
    for (const url of ['http://localhost:3000', 'http://[::1]/', 'about:blank', 'nonsense', '']) {
      expect(siteElsewhere(url), url).toBeUndefined()
    }
  })

  it('fills in the workspace’s port', () => {
    expect(withPort('http://localhost:$BATONSTAND_PORT/a', 55010)).toBe('http://localhost:55010/a')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell's way of writing it
    expect(withPort('${BATONSTAND_PORT}', 55010)).toBe('55010')
    expect(withPort('$BATONSTAND_PORTAL', 55010)).toBe('$BATONSTAND_PORTAL')
    expect(PreviewUrl.safeParse('http://localhost:$BATONSTAND_PORT').success).toBe(true)
    expect(PreviewUrl.safeParse('$BATONSTAND_PORT').success).toBe(true)
    expect(PreviewUrl.safeParse('not an address').success).toBe(false)
  })
})
