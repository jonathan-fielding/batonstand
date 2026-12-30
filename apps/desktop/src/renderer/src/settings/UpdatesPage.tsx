import {
  AUTO_DOWNLOAD_SETTING,
  SKIPPED_VERSION_SETTING,
  UPDATE_CHANNEL_SETTING,
  UPDATE_CHECKS_SETTING,
  UpdateChannel,
} from '@batonstand/protocol'
import { useSetSetting } from '../settings.ts'
import { BUTTON } from '../ui.tsx'
import { describeUpdateStatus, useUpdatePreferences, useUpdateStatus } from '../updates.ts'

import { Row, Toggle } from './controls.tsx'

/** General → Updates: how Batonstand looks for and gets new versions of itself. */
export function UpdatesPage() {
  const status = useUpdateStatus()
  const preferences = useUpdatePreferences()
  const setChannel = useSetSetting(UPDATE_CHANNEL_SETTING)
  const setSkipped = useSetSetting(SKIPPED_VERSION_SETTING)
  const busy =
    status?.state === 'checking' || status?.state === 'downloading' || status?.state === 'ready'
  return (
    <>
      <Row title="Status" description={describeUpdateStatus(status)}>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => window.api.updates.check()}
        >
          Check Now
        </button>
      </Row>
      <Row
        title="Check for updates automatically"
        description="Look for a new version when Batonstand starts and every six hours. Only GitHub is asked, without signing in, and all it’s told is the version you have."
      >
        <Toggle settingKey={UPDATE_CHECKS_SETTING} label="Check for updates automatically" />
      </Row>
      <Row
        title="Download updates automatically"
        description="Download a new version as soon as it’s found, ready to install when Batonstand restarts. Otherwise you’re asked first."
      >
        <Toggle settingKey={AUTO_DOWNLOAD_SETTING} label="Download updates automatically" />
      </Row>
      <Row
        title="Update channel"
        description="Beta also offers pre-releases: new things sooner, with more rough edges."
      >
        <select
          aria-label="Update channel"
          value={preferences?.channel ?? 'stable'}
          onChange={(event) => setChannel.mutate(UpdateChannel.parse(event.target.value))}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          <option value="stable">Stable</option>
          <option value="beta">Beta</option>
        </select>
      </Row>
      {preferences?.skipped && (
        <Row
          title="Skipped version"
          description={`Batonstand ${preferences.skipped} isn’t offered unless you check by hand.`}
        >
          <button type="button" className={BUTTON} onClick={() => setSkipped.mutate(null)}>
            Offer It Again
          </button>
        </Row>
      )}
    </>
  )
}
