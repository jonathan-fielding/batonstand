import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP_PATHS, backendPid, launchApp, type RunningApp } from './app.ts'

// Hardening: fuses, no Node in the renderer, strict CSP, navigation locked down.

const appDir = join(import.meta.dirname, '..')
const asar = (app: string) => join(app, 'Contents/Resources/app.asar')

describe('packaged builds', () => {
  it.each([
    ['release', APP_PATHS.release],
    ['debug', APP_PATHS.debug],
  ])('the %s build has the required fuses', (_name, app) => {
    // Exits non-zero, failing the test, if any fuse is wrong.
    execFileSync(process.execPath, [join(appDir, 'scripts/verify-fuses.mjs'), app], {
      stdio: 'pipe',
    })
  })

  it('the release build refuses to start with remote debugging', () => {
    const userData = mkdtempSync(join(tmpdir(), 'baton-security-'))
    const result = spawnSync(
      APP_PATHS.releaseExecutable,
      [`--user-data-dir=${userData}`, '--use-mock-keychain', '--remote-debugging-port=0'],
      { encoding: 'utf8', timeout: 20_000 },
    )
    rmSync(userData, { recursive: true, force: true })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('remote debugging is disabled in packaged builds')
  })

  it('the release build contains none of the debug-build test hooks', () => {
    const release = readFileSync(asar(APP_PATHS.release))
    const debug = readFileSync(asar(APP_PATHS.debug))
    for (const hook of [
      'BATON_TEST_SAVE_PATH',
      'BATON_TEST_MENU_ITEM_FILE',
      'BATON_TEST_MENU_FILE',
      'BATON_TEST_PICK_FOLDER_FILE',
      'BATON_TEST_PICK_FILES_FILE',
      'BATON_TEST_ATTENTION_FILE',
      'BATON_TEST_FOCUS_FILE',
      'BATON_TEST_OPEN_FILE',
      'BATON_TEST_AGENT_RECORDING',
      'BATON_TEST_GITHUB_URL',
      'BATON_TEST_APPS_DIR',
      'BATON_TEST_BACKGROUND',
      'remote debugging is allowed',
      // The transcript gallery and its fixtures.
      'gallery.html',
      'Every tool card',
    ]) {
      expect(debug.includes(hook), `${hook} in the debug build`).toBe(true)
      expect(release.includes(hook), `${hook} in the release build`).toBe(false)
    }
  })

  it('ignores ELECTRON_RUN_AS_NODE and NODE_OPTIONS', async () => {
    // With the fuses on, the app starts normally instead of running the script or failing on the
    // bad --require.
    const app = await launchApp({
      env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require /nonexistent/baton-hook.js' },
      args: ['-e', 'console.log("RAN" + "_AS_NODE")'],
    })
    try {
      await backendPid(app.page)
      expect(app.output()).not.toContain('RAN_AS_NODE')
      expect(app.output()).not.toContain('baton-hook')
    } finally {
      await app.close()
    }
  })
})

describe('renderer', () => {
  let app: RunningApp
  beforeAll(async () => {
    app = await launchApp()
  }, 30_000)
  afterAll(async () => {
    await app?.close()
  })

  it('has no Node, and only the preload API', async () => {
    const globals = await app.page.evaluate(() => ({
      require: typeof (globalThis as Record<string, unknown>).require,
      process: typeof (globalThis as Record<string, unknown>).process,
      module: typeof (globalThis as Record<string, unknown>).module,
      api: Object.keys(window.api).sort(),
    }))
    expect(globals).toEqual({
      require: 'undefined',
      process: 'undefined',
      module: 'undefined',
      api: [
        'backend',
        'invoke',
        'onMenuCommand',
        'onOpenWorkspace',
        'pathForFile',
        'pickFiles',
        'pickFolder',
        'preview',
        'previewSound',
        'setAppearance',
        'setShortcuts',
        'setViewing',
        'subscribe',
        'updates',
        'versions',
      ],
    })
  })

  it('is served with a strict content security policy', async () => {
    const headers = await app.page.evaluate(async () => {
      const response = await fetch(location.href)
      return {
        csp: response.headers.get('content-security-policy'),
        nosniff: response.headers.get('x-content-type-options'),
      }
    })
    expect(headers.csp).toMatch(
      /^default-src 'none'; script-src 'self'; style-src 'self' 'nonce-[A-Za-z0-9+/]+=*' 'sha256-[A-Za-z0-9+/]+=*';/,
    )
    expect(headers.csp).toContain("connect-src 'self'")
    expect(headers.csp).toContain("object-src 'none'")
    expect(headers.nosniff).toBe('nosniff')
  })

  it('blocks inline scripts, eval and outside connections', async () => {
    const blocked = await app.page.evaluate(async () => ({
      inline: (() => {
        const script = document.createElement('script')
        script.textContent = 'window.__ocInline = 1'
        document.head.append(script)
        return !('__ocInline' in window)
      })(),
      // From a page task: DevTools' own evaluation is exempt from the CSP.
      eval: await new Promise((resolve) =>
        setTimeout(() => {
          try {
            // biome-ignore lint/security/noGlobalEval: checking that the CSP blocks it
            eval('1')
            resolve(false)
          } catch {
            resolve(true)
          }
        }, 0),
      ),
      fetch: await fetch('http://example.com').then(
        () => false,
        () => true,
      ),
    }))
    expect(blocked).toEqual({ inline: true, eval: true, fetch: true })
  })

  it('opens no windows and stays on its own page', async () => {
    // http and about: URLs: the app hands only https links to the default browser.
    const opened = await app.page.evaluate(() => window.open('about:blank') === null)
    expect(opened).toBe(true)
    await app.page.evaluate(() => {
      location.href = 'http://example.com/'
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(app.page.url()).toBe('app://batonstand/index.html')
    expect(app.page.context().pages()).toHaveLength(1)
  })
})
