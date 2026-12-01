import type { BackendCrash } from '@batonstand/protocol'

export interface RestartPolicyOptions {
  /** Restarts allowed inside `windowMs`. The next crash gives up. */
  maxRestarts: number
  windowMs: number
  /** Delay before the first restart; doubles for each recent crash. */
  baseDelayMs: number
  maxDelayMs: number
}

const DEFAULT_RESTART_POLICY: RestartPolicyOptions = {
  maxRestarts: 3,
  windowMs: 60_000,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
}

export type RestartDecision = { action: 'restart'; delayMs: number } | { action: 'give-up' }

/** Decides whether to restart a crashed backend (at most 3 times in 60 s). */
export class RestartPolicy {
  readonly #options: RestartPolicyOptions
  #crashes: BackendCrash[] = []

  constructor(options: Partial<RestartPolicyOptions> = {}) {
    this.#options = { ...DEFAULT_RESTART_POLICY, ...options }
  }

  /** Crashes inside the current window, oldest first. */
  get recentCrashes(): BackendCrash[] {
    return [...this.#crashes]
  }

  recordCrash(crash: BackendCrash): RestartDecision {
    const { maxRestarts, windowMs, baseDelayMs, maxDelayMs } = this.#options
    this.#crashes = this.#crashes.filter((c) => crash.at - c.at < windowMs)
    this.#crashes.push(crash)
    const count = this.#crashes.length
    if (count > maxRestarts) return { action: 'give-up' }
    return { action: 'restart', delayMs: Math.min(baseDelayMs * 2 ** (count - 1), maxDelayMs) }
  }

  reset(): void {
    this.#crashes = []
  }
}
