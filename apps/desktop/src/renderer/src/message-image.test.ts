import { describe, expect, it } from 'vitest'
import { imagePath } from './attachments.ts'

describe('imagePath', () => {
  it('takes a path as it is, or out of a file: address', () => {
    expect(imagePath('/Users/me/work/.context/shot.png')).toBe('/Users/me/work/.context/shot.png')
    expect(imagePath('.context/shot.png')).toBe('.context/shot.png')
    expect(imagePath('file:///Users/me/a%20shot.png')).toBe('/Users/me/a shot.png')
    expect(imagePath('/Users/me/a%20shot.png?v=2')).toBe('/Users/me/a shot.png')
  })

  it('leaves the web alone', () => {
    expect(imagePath('https://example.com/a.png')).toBeNull()
    expect(imagePath('')).toBeNull()
  })
})
