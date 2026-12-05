/**
 * Runs each step of stopping the backend in turn. One that fails is logged and the rest still
 * run, so a stuck archive or terminal can't leave Claude Code running or the database open.
 */
export async function shutDown(
  steps: readonly (readonly [name: string, step: () => Promise<unknown>])[],
  log: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
): Promise<void> {
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (error) {
      log(`[backend] stopping ${name}:`, error)
    }
  }
}

/**
 * Logs a promise rejected with nothing to catch it. Node's default ends the process, which
 * would stop every chat's turn for one missing `.catch`; the backend logs it and carries on.
 */
export function logUnhandledRejections(
  process: Pick<NodeJS.Process, 'on'>,
  log: (message: string, reason: unknown) => void = (message, reason) =>
    console.error(message, reason),
): void {
  process.on('unhandledRejection', (reason) => log('[backend] unhandled rejection:', reason))
}
