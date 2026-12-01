import { join } from 'node:path'
import { createLogger, LOG_FILES, RotatingFile, teeConsole } from '@batonstand/logger'
import { app } from 'electron'

export interface MainLogs {
  dir: string
  /** `backend.log`, written from the backend process's output. */
  backend: RotatingFile
}

/**
 * Opens the log files in `<userData>/logs` and copies main's console output into `main.log`.
 * Call after the userData path is final.
 */
export function setUpMainLogging(): MainLogs {
  const dir = join(app.getPath('userData'), 'logs')
  const mainFile = new RotatingFile(join(dir, LOG_FILES.main))
  const backend = new RotatingFile(join(dir, LOG_FILES.backend))
  teeConsole(mainFile)

  const log = createLogger(mainFile, 'main')
  log.info(
    `Batonstand ${app.getVersion()} starting: Electron ${process.versions.electron},`,
    `${process.platform} ${process.getSystemVersion()} ${process.arch}${app.isPackaged ? '' : ' (dev)'}`,
  )
  // `uncaughtExceptionMonitor` records the error without changing how Electron handles it.
  process.on('uncaughtExceptionMonitor', (error, origin) => log.error(`${origin}:`, error))
  process.on('unhandledRejection', (reason) => log.error('unhandled rejection:', reason))

  return { dir, backend }
}
