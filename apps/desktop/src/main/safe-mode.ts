import { execFile } from 'node:child_process'

/**
 * Safe mode: no extension runs and no installed theme is offered. Asked for by
 * holding ⌥ while the app opens, or with `--safe-mode`.
 */

/** AppKit's `NSEventModifierFlagOption`. */
const OPTION = 1 << 19

/** How long the app waits to hear which keys are held before opening as usual. */
const WAIT_MS = 2000

/** The modifier keys held right now, as AppKit has them. Electron can't say, so macOS is asked. */
export function modifierFlags(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', 'ObjC.import("Cocoa"); Number($.NSEvent.modifierFlags)'],
      { timeout: WAIT_MS },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
  })
}

/** Whether ⌥ is held. False if that can't be found out. */
export async function optionHeld(flags: () => Promise<string> = modifierFlags): Promise<boolean> {
  try {
    const said = (await flags()).trim()
    if (!/^\d+$/.test(said)) throw new Error(`unexpected answer: ${said.slice(0, 100)}`)
    const held = (Number(said) & OPTION) !== 0
    console.log(`[safe-mode] ⌥ ${held ? 'held' : 'not held'}`)
    return held
  } catch (error) {
    console.warn('[safe-mode] couldn’t read the keys held:', (error as Error).message)
    return false
  }
}
