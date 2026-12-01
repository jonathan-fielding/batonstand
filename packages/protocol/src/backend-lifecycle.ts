export interface BackendCrash {
  /** Epoch milliseconds. */
  at: number
  /** Exit code of the backend process, or `null` if it didn't start in time. */
  exitCode: number | null
  reason: 'exited' | 'start-timeout'
}

/** The backend as main sees it. Pushed to the renderer on every change. */
export type BackendStatus =
  | { state: 'starting'; attempt: number }
  | { state: 'running'; pid: number }
  | { state: 'restarting'; delayMs: number; crashes: BackendCrash[] }
  | { state: 'failed'; crashes: BackendCrash[] }
  | { state: 'stopped' }
