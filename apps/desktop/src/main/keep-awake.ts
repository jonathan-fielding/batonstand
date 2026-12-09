/** What's used of Electron's powerSaveBlocker, so this can be tested without it. */
export interface PowerSaveBlocker {
  start(type: 'prevent-app-suspension'): number
  stop(id: number): void
}

/**
 * Keeps the Mac from sleeping when it's idle, as `caffeinate -i` does. The display may still
 * sleep. macOS lets go of it if the app quits or crashes.
 */
export function createKeepAwake(blocker: PowerSaveBlocker, log: (line: string) => void) {
  let id: number | undefined
  return {
    set(on: boolean) {
      if (on === (id !== undefined)) return
      if (id === undefined) {
        id = blocker.start('prevent-app-suspension')
        log('keeping the Mac awake')
      } else {
        blocker.stop(id)
        id = undefined
        log('letting the Mac sleep')
      }
    },
  }
}

export type KeepAwake = ReturnType<typeof createKeepAwake>
