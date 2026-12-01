import { randomBytes } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ARTIFACT_SCHEME, EXTENSION_SCHEME } from '@batonstand/protocol'
import { app, type BrowserWindow, net, protocol, type Session } from 'electron'
import { frameMayGo } from './frame-navigation.ts'
import { openExternal } from './open-external.ts'
import { isSameOrigin } from './origin.ts'
import { attachPreview, watchPreview } from './preview.ts'

/** The renderer is served from `app://batonstand/…` instead of `file://`. */
const APP_SCHEME = 'app'
const APP_HOST = 'batonstand'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

/** Where the page names the nonce for style elements its scripts add (the terminal's). */
const NONCE_PLACEHOLDER = '__BATON_STYLE_NONCE__'

/** The one style Electron's `<webview>` element gives itself, in the browser preview. */
const WEBVIEW_STYLE = "'sha256-XNfYdUW7S7AWSxlvq47SGsGIxvvzKwvUGdsFQQ/zXf4='"

/** A page's policy; `<style>` elements need the nonce it was served with. */
const productionCsp = (styleNonce: string) =>
  [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'self' 'nonce-${styleNonce}' ${WEBVIEW_STYLE}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    // Published artifacts and extensions' pages, each in a sandbox.
    `frame-src ${ARTIFACT_SCHEME}: ${EXTENSION_SCHEME}:`,
  ].join('; ')

/** Vite's dev server injects an inline React Refresh preamble and talks over a websocket. */
function devCsp(devOrigin: string): string {
  const ws = devOrigin.replace(/^http/, 'ws')
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${devOrigin}`,
    `style-src 'self' 'unsafe-inline' ${devOrigin}`,
    `img-src 'self' data: blob: ${devOrigin}`,
    `font-src 'self' ${devOrigin}`,
    `connect-src 'self' ${devOrigin} ${ws}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    `frame-src ${ARTIFACT_SCHEME}: ${EXTENSION_SCHEME}:`,
  ].join('; ')
}

/**
 * The `--inspect` fuse doesn't cover Chromium's remote debugging switches, which would let
 * another local process drive the renderer. Packaged builds refuse to start with them, except
 * debug builds made with `pnpm package:debug`, which exist to be tested over DevTools.
 */
export function refuseRemoteDebugging(): void {
  if (!app.isPackaged) return
  const flags = ['remote-debugging-port', 'remote-debugging-pipe']
  if (!flags.some((flag) => app.commandLine.hasSwitch(flag))) return
  if (__BATON_DEBUG_BUILD__) {
    console.warn('Batonstand: debug build, remote debugging is allowed')
    return
  }
  console.error('Batonstand: remote debugging is disabled in packaged builds')
  app.exit(1)
}

/** Must run before `app` is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    { scheme: ARTIFACT_SCHEME, privileges: { standard: true, secure: true } },
    {
      scheme: EXTENSION_SCHEME,
      // A page may fetch its own files and load modules, from its sandbox's empty origin.
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ])
}

/** Serves files from the built renderer folder, with the CSP as a response header. */
export function handleAppScheme(session: Session, rendererDir: string): void {
  const root = resolve(rendererDir)
  session.protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url)
    if (url.host !== APP_HOST) return new Response('Not found', { status: 404 })
    const pathname = decodeURIComponent(url.pathname)
    const file = resolve(join(root, pathname === '/' ? 'index.html' : pathname))
    const rel = relative(root, file)
    if (rel.startsWith('..') || rel.startsWith(sep) || rel === '') {
      return new Response('Not found', { status: 404 })
    }
    const response = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(response.headers)
    // A new nonce each time a page is served.
    const nonce = randomBytes(16).toString('base64')
    headers.set('Content-Security-Policy', productionCsp(nonce))
    headers.set('X-Content-Type-Options', 'nosniff')
    const body = file.endsWith('.html')
      ? (await response.text()).replaceAll(NONCE_PLACEHOLDER, nonce)
      : response.body
    headers.delete('Content-Length')
    return new Response(body, { status: response.status, headers })
  })
}

/** Adds a CSP header to the Vite dev server's responses. */
export function applyDevCsp(session: Session, devUrl: string): void {
  const origin = new URL(devUrl).origin
  const csp = devCsp(origin)
  session.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] },
    })
  })
}

/**
 * Gives the window's session no way to the network: every connection goes to a proxy that
 * isn't there. Its pages are served from disk and everything else goes through the backend, so
 * this takes nothing from the app. It stops what a published artifact's policy can't, such as
 * WebRTC connecting over TCP. In development, this Mac stays reachable for the dev server.
 */
export function cutOffNetwork(session: Session, { loopback }: { loopback: boolean }) {
  return session.setProxy({
    mode: 'fixed_servers',
    proxyRules: 'socks5://127.0.0.1:1',
    // Chromium reaches this Mac directly unless told not to.
    proxyBypassRules: loopback ? '' : '<-loopback>',
  })
}

/** Permissions the app's own pages get: writing text to the clipboard (Copy buttons). */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write'])

/**
 * Denies every permission request (camera, notifications, …) except the few the app's own
 * pages use, and those only from `appOrigin`.
 */
export function denyPermissions(session: Session, appOrigin: string): void {
  const allowed = (permission: string, origin: string | undefined) =>
    ALLOWED_PERMISSIONS.has(permission) && origin !== undefined && isSameOrigin(origin, appOrigin)
  session.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  )
  session.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    allowed(permission, requestingOrigin),
  )
}

/** Keeps the window on the app's own origin; web links open in the default browser. */
export function lockNavigation(window: BrowserWindow, allowedOrigin: string): void {
  const contents = window.webContents
  contents.on('will-navigate', (event, url) => {
    if (!isSameOrigin(url, allowedOrigin)) {
      event.preventDefault()
      openExternal(url)
    }
  })
  // A frame holds a published artifact or an extension's page, which stay where they are.
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const byApp = event.initiator === contents.mainFrame
    if (!frameMayGo(event.url, event.frame?.url ?? '', byApp)) event.preventDefault()
  })
  // Nor over WebRTC, which the app itself has no use for.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  // hardenAllWebContents allows no webviews but the browser preview's.
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
}

/**
 * For every web contents, not only our main window: no new windows, and no webviews but the
 * app's own browser previews (preview.ts).
 */
export function hardenAllWebContents(appOrigin: string): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event, preferences, params) => {
      const ours = contents.getType() === 'window' && isSameOrigin(contents.getURL(), appOrigin)
      if (!ours || !attachPreview(preferences, params)) event.preventDefault()
    })
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (contents.getType() === 'webview') watchPreview(contents)
  })
}
