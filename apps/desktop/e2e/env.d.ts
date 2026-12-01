// Tests call `window.api` inside `page.evaluate`, which runs in the renderer.
import type { DesktopApi } from '@batonstand/protocol'

declare global {
  interface Window {
    readonly api: DesktopApi
  }
}
