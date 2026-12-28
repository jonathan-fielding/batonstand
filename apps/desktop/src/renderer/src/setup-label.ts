import type { Workspace } from '@batonstand/protocol'

/** “Setting up 2 of 3”, or “Waiting to set up” when none has started; null once all are ready. */
export function setupLabel(
  members: readonly Pick<Workspace, 'state' | 'setupWaiting'>[],
): string | null {
  const setting = members.filter((w) => w.state === 'initializing' || w.state === 'setting_up')
  if (setting.length === 0) return null
  if (setting.every((w) => w.setupWaiting)) return 'Waiting to set up'
  return `Setting up ${setting.length} of ${members.length}`
}
