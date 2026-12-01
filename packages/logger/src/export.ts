import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
// The browser build: fflate's Node build declares a top-level `require` (for worker threads, which
// only its async API uses), and that collides with the `require` shim electron-vite adds to ESM
// bundles. zipSync is the same pure JavaScript in both builds.
import { strToU8, type Zippable, zipSync } from 'fflate/browser'

export interface ExportLogsOptions {
  logsDir: string
  zipPath: string
  /** Written as `about.txt`: versions and platform, to help whoever reads the logs. */
  about: Record<string, string>
  now?: Date
}

/** Zips every `.log` file in `logsDir`, plus `about.txt`. Returns the names it included. */
export function exportLogs({
  logsDir,
  zipPath,
  about,
  now = new Date(),
}: ExportLogsOptions): string[] {
  const names = readdirSync(logsDir)
    .filter((name) => name.endsWith('.log') && statSync(join(logsDir, name)).isFile())
    .sort()
  const files: Zippable = {}
  for (const name of names) files[`logs/${name}`] = readFileSync(join(logsDir, name))
  const aboutText = Object.entries({ ...about, Exported: now.toISOString() })
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n')
  files['about.txt'] = strToU8(`${aboutText}\n`)
  writeFileSync(zipPath, zipSync(files, { level: 6, mtime: now }))
  return names
}

/** `Batonstand-logs-2026-11-27-091502.zip`, in local time. */
export function exportFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `Batonstand-logs-${date}-${time}.zip`
}
