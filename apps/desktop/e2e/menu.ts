import { execFileSync } from 'node:child_process'

/** Runs JavaScript for Automation (macOS accessibility). Throws if access isn't allowed. */
function jxa(script: string, ...args: string[]): string {
  return execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  }).trim()
}

/** Whether this terminal may drive other apps' UI (System Settings → Privacy → Accessibility). */
export function canUseAccessibility(pid: number): boolean {
  try {
    clickMenu(pid, [])
    return true
  } catch {
    return false
  }
}

/**
 * Clicks a menu item in the app with this pid, by path: `['Help', 'Logs', 'Export Logs…']`.
 * An empty path only checks that the app's menu bar can be read.
 */
export function clickMenu(pid: number, path: string[]): void {
  jxa(
    `function run(argv) {
      const [pid, ...path] = argv
      const proc = Application('System Events').processes.whose({ unixId: Number(pid) })[0]
      let item = proc.menuBars[0]
      item.menuBarItems.length // fails without accessibility access
      path.forEach((name, i) => {
        item = i === 0 ? item.menuBarItems.byName(name) : item.menus[0].menuItems.byName(name)
        if (i < path.length - 1) { item.click(); delay(0.2) }
      })
      if (path.length) item.click()
      return 'ok'
    }`,
    String(pid),
    ...path,
  )
}

/**
 * Brings the app with this pid to the front and types a key with modifiers, as a person would:
 * `pressKey(pid, 'b', ['command', 'option'])`. Menu shortcuts only see real key events.
 */
export function pressKey(pid: number, key: string, modifiers: string[] = []): void {
  jxa(
    `function run(argv) {
      const [pid, key, ...modifiers] = argv
      const events = Application('System Events')
      const proc = events.processes.whose({ unixId: Number(pid) })[0]
      proc.frontmost = true
      delay(0.3)
      events.keystroke(key, { using: modifiers.map((m) => m + ' down') })
      return 'ok'
    }`,
    String(pid),
    key,
    ...modifiers,
  )
}
