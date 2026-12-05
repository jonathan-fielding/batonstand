import type { UsageSurface } from '@batonstand/protocol'

/** Says a part of the app was used, for extensions allowed to count it. */
export function reportUsage(surface: UsageSurface): void {
  void window.api.invoke('usage.report', { surface })
}
