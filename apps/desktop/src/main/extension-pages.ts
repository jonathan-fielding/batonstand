import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { EXTENSION_SCHEME } from '@batonstand/protocol'
import type { Session } from 'electron'

/**
 * Serves extensions' pages at `baton-ext://<id>/…`: the files of that
 * extension's UI folder and nothing else, to be shown in a sandboxed frame with no network.
 */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

/** Where every page finds the bridge to its extension; not a file of the package. */
export const BRIDGE_PATH = '/__baton/bridge.js'

/**
 * `window.batonstand`: how a page talks to its extension, through the app's window that frames
 * it. The app sends the theme's colours the same way.
 */
export const BRIDGE = `(() => {
  const waiting = new Map()
  const listeners = new Set()
  let next = 0
  const send = (message) => window.parent.postMessage({ source: 'batonstand-page', ...message }, '*')
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data?.source !== 'batonstand') return
    if (data.type === 'theme') {
      const root = document.documentElement
      for (const [name, value] of Object.entries(data.variables)) root.style.setProperty(name, value)
      root.style.colorScheme = data.appearance
      root.dataset.appearance = data.appearance
    } else if (data.type === 'reply') {
      const request = waiting.get(data.id)
      waiting.delete(data.id)
      if (data.error === undefined) request?.resolve(data.reply)
      else request?.reject(new Error(data.error))
    } else if (data.type === 'message') {
      for (const listener of listeners) listener(data.message)
    }
  })
  window.batonstand = Object.freeze({
    page: new URLSearchParams(location.search).get('page'),
    request: (message) =>
      new Promise((resolve, reject) => {
        const id = next++
        waiting.set(id, { resolve, reject })
        send({ type: 'request', id, message })
      }),
    onMessage: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  send({ type: 'ready' })
})()
`

/** What a page may do: run its own scripts and styles, and load only its own files. */
const policy = (origin: string, appOrigin: string) =>
  [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${origin}`,
    `style-src ${origin} 'unsafe-inline'`,
    `img-src ${origin} data: blob:`,
    `media-src ${origin} data: blob:`,
    `font-src ${origin} data:`,
    `connect-src ${origin}`,
    "base-uri 'none'",
    "form-action 'none'",
    // Only the app's own pages may frame it.
    `frame-ancestors ${appOrigin.startsWith('app:') ? 'app:' : appOrigin}`,
    "webrtc 'block'",
  ].join('; ')

/** The file of a root that a path means; undefined if there's none inside it. */
export async function pageFile(root: string, pathname: string): Promise<string | undefined> {
  try {
    const decoded = decodeURIComponent(pathname)
    const wanted = await realpath(join(root, decoded === '/' ? 'index.html' : decoded))
    // After links are followed.
    if (!wanted.startsWith(`${await realpath(root)}${sep}`)) return undefined
    return (await stat(wanted)).isFile() ? wanted : undefined
  } catch {
    return undefined
  }
}

export function createExtensionPages(pluginsDir: string, appOrigin: string) {
  const roots = new Map<string, string>()

  return {
    /** Replaces what's served. A folder outside the installed plugins is never served. */
    async serve(pages: readonly { id: string; root: string }[]): Promise<void> {
      const inside = await realpath(pluginsDir).catch(() => undefined)
      const found: [string, string][] = []
      for (const { id, root } of pages) {
        const real = await realpath(root).catch(() => undefined)
        if (real && inside && real.startsWith(`${inside}${sep}`)) found.push([id, real])
      }
      roots.clear()
      for (const [id, root] of found) roots.set(id, root)
    },
    handle(session: Session): void {
      session.protocol.handle(EXTENSION_SCHEME, async (request) => {
        const url = new URL(request.url)
        const root = roots.get(url.hostname)
        if (!root) return new Response('Not found', { status: 404 })
        let body: string | Uint8Array<ArrayBuffer> = BRIDGE
        let type = TYPES['.js']
        if (url.pathname !== BRIDGE_PATH) {
          const file = await pageFile(root, url.pathname)
          if (!file) return new Response('Not found', { status: 404 })
          body = new Uint8Array(await readFile(file))
          type = TYPES[extname(file).toLowerCase()]
        }
        return new Response(body, {
          headers: {
            'Content-Type': type ?? 'application/octet-stream',
            'Content-Security-Policy': policy(`${EXTENSION_SCHEME}://${url.hostname}`, appOrigin),
            'X-Content-Type-Options': 'nosniff',
            'X-DNS-Prefetch-Control': 'off',
            'Referrer-Policy': 'no-referrer',
            // A package loaded again from its folder keeps its addresses.
            'Cache-Control': 'no-store',
            // A sandboxed page's origin is no origin at all; its modules still load.
            'Access-Control-Allow-Origin': '*',
          },
        })
      })
    },
  }
}
export type ExtensionPages = ReturnType<typeof createExtensionPages>
