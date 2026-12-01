export { exportFileName, exportLogs } from './export.ts'
export {
  createLineWriter,
  createLogger,
  formatLine,
  type Logger,
  type LogSink,
  teeConsole,
} from './logger.ts'
export { RotatingFile } from './rotating-file.ts'

/** The three log files in the logs folder. */
export const LOG_FILES = {
  main: 'main.log',
  backend: 'backend.log',
  agents: 'agents.log',
} as const
