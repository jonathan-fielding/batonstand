import { describe, expect, it } from 'vitest'
import { followsAfterScroll } from './follow-newest.ts'

/** A view 100 px tall onto 500 px of chat, scrolled to `scrollTop`; 400 is the end. */
const at = (scrollTop: number, scrollHeight = 500) => ({
  scrollTop,
  scrollHeight,
  clientHeight: 100,
})

describe('following a chat’s newest message', () => {
  it('stops once the reader scrolls up', () => {
    expect(followsAfterScroll(true, 400, at(300))).toBe(false)
  })

  it('starts again at the end, or as good as', () => {
    expect(followsAfterScroll(false, 300, at(400))).toBe(true)
    expect(followsAfterScroll(false, 300, at(393.5))).toBe(true)
    expect(followsAfterScroll(false, 300, at(380))).toBe(false)
  })

  it('goes on while what’s new arrives below', () => {
    // On its way to an end that has moved since.
    expect(followsAfterScroll(true, 400, at(500, 900))).toBe(true)
    expect(followsAfterScroll(true, 400, at(400, 900))).toBe(true)
  })

  it('stays off while the reader scrolls down short of the end', () => {
    expect(followsAfterScroll(false, 100, at(200))).toBe(false)
  })

  it('starts again where the end was, if more has arrived by the time it’s heard of', () => {
    // 500 px tall when last drawn, 745 by now.
    expect(followsAfterScroll(false, 0, at(400, 745), 500)).toBe(true)
    expect(followsAfterScroll(false, 0, at(380, 745), 500)).toBe(false)
  })

  it('isn’t taken to the end by what grows above the reader', () => {
    // 100 px short of the end, and moved down by the 245 px that grew above.
    expect(followsAfterScroll(false, 300, at(545, 745), 500)).toBe(false)
  })

  it('follows a chat too short to scroll', () => {
    expect(followsAfterScroll(false, 0, at(0, 80))).toBe(true)
  })
})
