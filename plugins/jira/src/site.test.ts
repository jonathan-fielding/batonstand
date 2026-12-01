import { describe, expect, it } from 'vitest'
import { isCloudSite, typedAddress } from './site.ts'

describe('a typed address', () => {
  it('takes a Cloud site by its name, its host or any address on it', () => {
    for (const typed of [
      'acme',
      ' Acme.atlassian.net ',
      'https://acme.atlassian.net',
      'https://acme.atlassian.net/jira/software/projects/AB/boards/1?x=1',
      'acme.atlassian.net/browse/AB-1',
    ]) {
      const url = typedAddress(typed)
      expect(url?.origin, typed).toBe('https://acme.atlassian.net')
      expect(url && isCloudSite(url), typed).toBe(true)
    }
  })

  it('takes any other address that’s https, or on this Mac', () => {
    expect(typedAddress('jira.example.com/jira')?.href).toBe('https://jira.example.com/jira')
    expect(typedAddress('http://127.0.0.1:8080')?.origin).toBe('http://127.0.0.1:8080')
    for (const typed of ['https://jira.example.com', 'https://atlassian.net']) {
      const url = typedAddress(typed)
      expect(url && isCloudSite(url), typed).toBe(false)
    }
    expect(typedAddress('acme.atlassian.net.example.com')?.hostname).toBe(
      'acme.atlassian.net.example.com',
    )
  })

  it('refuses what would send a token in the open, or isn’t an address', () => {
    for (const typed of [
      '',
      'http://acme.atlassian.net',
      'http://jira.example.com',
      'ftp://jira.example.com',
      'https://me:secret@jira.example.com',
      'two words',
    ]) {
      expect(typedAddress(typed), typed).toBeUndefined()
    }
  })
})
