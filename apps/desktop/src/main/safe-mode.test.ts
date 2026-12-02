import { describe, expect, it, vi } from 'vitest'
import { modifierFlags, optionHeld } from './safe-mode.ts'

const answering = (text: string) => () => Promise.resolve(text)

describe('optionHeld', () => {
  it('finds ⌥ among the keys held', async () => {
    expect(await optionHeld(answering('524288\n'))).toBe(true)
    // With ⌘ too, and the flags that say which side's key it is.
    expect(await optionHeld(answering(String(524288 + 1048576 + 0x120)))).toBe(true)
  })

  it('is not held for no keys, or others', async () => {
    expect(await optionHeld(answering('0\n'))).toBe(false)
    expect(await optionHeld(answering('1048576'))).toBe(false)
  })

  it('is not held when that can’t be found out', async () => {
    expect(await optionHeld(() => Promise.reject(new Error('no osascript')))).toBe(false)
    expect(await optionHeld(answering('undefined'))).toBe(false)
  })

  it.runIf(process.platform === 'darwin')('gets a number from macOS', async () => {
    // A busy CI Mac sometimes answers "No room" the first time: ask again.
    await vi.waitFor(async () => expect((await modifierFlags()).trim()).toMatch(/^\d+$/), {
      timeout: 15_000,
      interval: 500,
    })
  })
})
