import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backendPid, launchApp, type RunningApp } from './app.ts'
import { canUseAccessibility, clickMenu } from './menu.ts'

let app: RunningApp
const outDir = mkdtempSync(join(tmpdir(), 'baton-export-'))
const zipPath = join(outDir, 'logs.zip')

beforeAll(async () => {
  // Debug-build hook: Export Logs… saves here without a dialog.
  app = await launchApp({ env: { BATON_TEST_SAVE_PATH: zipPath } })
  await backendPid(app.page)
}, 30_000)

afterAll(async () => {
  await app?.close()
  rmSync(outDir, { recursive: true, force: true })
})

const logsDir = () => join(app.userData, 'logs')
const readLog = (name: string) => readFileSync(join(logsDir(), name), 'utf8')

const waitFor = async (check: () => boolean, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe('logs, end to end in the packaged app', () => {
  it('writes main, backend and agent logs in the app data folder', () => {
    expect(readLog('main.log')).toMatch(/INFO {2}\[main\] Batonstand .* starting: Electron 45\./)
    expect(readLog('main.log')).toMatch(/\[backend\] running \(pid \d+\)/)
    expect(readLog('backend.log')).toMatch(/--- backend starting \(attempt 1\) ---/)
    expect(readLog('backend.log')).toMatch(/STDOUT \[backend\] starting \(pid \d+, protocol 1/)
    expect(readLog('backend.log')).toMatch(/STDOUT \[backend\] ready/)
    expect(existsSync(join(logsDir(), 'agents.log'))).toBe(true)
  })

  it('records a backend crash in both logs', async () => {
    const pid = await backendPid(app.page)
    process.kill(pid, 'SIGKILL')
    await backendPid(app.page)
    expect(readLog('backend.log')).toMatch(
      /--- backend exited \(code 9\) ---\n.*--- backend starting \(attempt 2\) ---/,
    )
    expect(readLog('main.log')).toMatch(/ERROR \[backend\] exited \(code 9\); restart/)
  })

  it('Export Logs… makes a zip with all three logs (menu item clicked through Electron)', async () => {
    // Works without Accessibility access, so this runs on CI too.
    await app.clickMenuItem('export-logs')
    await waitFor(() => existsSync(zipPath))
    expectCompleteExport()
  })

  it('Help → Logs → Export Logs… makes a zip with all three logs (real menu click)', async (context) => {
    if (!canUseAccessibility(app.pid)) {
      context.skip('this terminal has no Accessibility access, so the menu cannot be clicked')
    }
    rmSync(zipPath, { force: true })
    clickMenu(app.pid, ['Help', 'Logs', 'Export Logs…'])
    await waitFor(() => existsSync(zipPath))
    expectCompleteExport()
  })
})

function expectCompleteExport(): void {
  const listing = execFileSync('/usr/bin/unzip', ['-Z1', zipPath], { encoding: 'utf8' })
    .trim()
    .split('\n')
  expect(listing.sort()).toEqual([
    'about.txt',
    'logs/agents.log',
    'logs/backend.log',
    'logs/main.log',
  ])
  const about = execFileSync('/usr/bin/unzip', ['-p', zipPath, 'about.txt'], { encoding: 'utf8' })
  expect(about).toMatch(/^App: Batonstand /m)
  expect(about).toMatch(/^Electron: 45\./m)
  expect(readLog('main.log')).toMatch(/\[logs\] exported agents\.log, backend\.log, main\.log to /)
}
