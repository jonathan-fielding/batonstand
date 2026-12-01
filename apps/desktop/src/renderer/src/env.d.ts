import type { DesktopApi } from '@batonstand/protocol'

declare global {
  interface Window {
    readonly api: DesktopApi
  }
}
