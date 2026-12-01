import { appendFileSync } from 'node:fs'
import { shell } from 'electron'
import { opensInBrowser } from './origin.ts'

/** Hands a link to the default browser, if it's one the app may; says whether it did. */
export function openExternal(url: string): boolean {
  if (!opensInBrowser(url)) return false
  // End-to-end tests note the link: they must not open the user's browser.
  if (__BATON_DEBUG_BUILD__) {
    const noted = process.env.BATON_TEST_OPEN_FILE
    if (noted) {
      appendFileSync(noted, `${url}\n`)
      return true
    }
  }
  void shell.openExternal(url)
  return true
}
