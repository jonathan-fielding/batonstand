import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ARTIFACT_SCHEME } from '@batonstand/protocol'
import type { Session } from 'electron'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const VERSION = /^\/([1-9]\d{0,5})$/
/** A template's preview, named by a hash of what it holds. */
const PREVIEW = /^\/([0-9a-f]{64})$/

/** The file a published version, or a preview, is in; undefined for any other address. */
function pageFile({ hostname, pathname }: URL): string | undefined {
  if (hostname === 'preview') {
    const name = PREVIEW.exec(pathname)?.[1]
    return name && join('previews', `${name}.html`)
  }
  const version = VERSION.exec(pathname)?.[1]
  return ID.test(hostname) && version ? join(hostname, `${version}.html`) : undefined
}

/**
 * What a published page may do: run its own scripts and styles, in a sandbox with an origin of
 * its own, and load nothing from anywhere (no network, to stay on this Mac).
 */
const policy = (appOrigin: string) =>
  [
    'sandbox allow-scripts',
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    // Only the app's own pages may frame it.
    `frame-ancestors ${appOrigin.startsWith('app:') ? 'app:' : appOrigin}`,
    "webrtc 'block'",
  ].join('; ')

/**
 * Serves `artifact://<id>/<version>` and `artifact://preview/<name>` from the folder of
 * published pages: those names, and nothing else of the disk.
 */
export function handleArtifactScheme(session: Session, dir: string, appOrigin: string): void {
  session.protocol.handle(ARTIFACT_SCHEME, async (request) => {
    const file = pageFile(new URL(request.url))
    const page = file ? await readFile(join(dir, file)).catch(() => undefined) : undefined
    if (!page) return new Response('Not found', { status: 404 })
    return new Response(new Uint8Array(page), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': policy(appOrigin),
        'X-Content-Type-Options': 'nosniff',
        'X-DNS-Prefetch-Control': 'off',
        'Referrer-Policy': 'no-referrer',
      },
    })
  })
}
