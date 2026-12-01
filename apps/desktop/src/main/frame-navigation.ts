import { ARTIFACT_SCHEME, EXTENSION_SCHEME } from '@batonstand/protocol'

/**
 * Where a frame may go. A published artifact stays among artifacts, so it can't send anything
 * out by going somewhere. An extension's page stays within its own extension, as the app takes
 * what comes from its frame for that extension's.
 */
export function frameMayGo(to: string, from: string, byApp: boolean): boolean {
  const target = URL.parse(to)
  if (!target) return false
  const artifact = target.protocol === `${ARTIFACT_SCHEME}:`
  const extension = target.protocol === `${EXTENSION_SCHEME}:`
  if (byApp) return artifact || extension
  const current = URL.parse(from)
  if (current?.protocol === `${EXTENSION_SCHEME}:`) {
    return extension && target.host === current.host
  }
  return artifact
}
