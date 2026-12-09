import { KEEP_AWAKE_SETTING } from '@batonstand/protocol'
import type { Changes } from './changes.ts'
import type { Database } from './db/index.ts'
import type { HostClient } from './host-client.ts'

/**
 * Tells main to keep the Mac awake while the setting is on and a chat is running. One waiting
 * for the user isn't: nothing happens until they answer.
 */
export function createKeepAwake({
  db,
  host,
  changes,
}: {
  db: Database
  host: Pick<HostClient, 'call'>
  changes: Changes
}) {
  let awake = false
  const update = () => {
    const on =
      db.reads.getSetting(KEEP_AWAKE_SETTING) &&
      db.reads.sessionStatuses().some(({ status }) => status === 'running')
    if (on === awake) return
    awake = on
    void host
      .call('power.keepAwake', { on })
      .catch((error) => console.error('[power] couldn’t tell main:', error))
  }
  const stop = changes.subscribe(update)
  update()
  return { stop }
}
