import {
  COMPLETION_SOUNDS,
  CompletionSound,
  NOTIFICATIONS_SETTING,
  SOUND_SETTING,
} from '@batonstand/protocol'
import { useSetSetting, useSetting } from '../settings.ts'
import { BUTTON, Switch } from '../ui.tsx'

import { Row } from './controls.tsx'

const SOUND_NAMES: Record<CompletionSound, string> = {
  chime: 'Chime',
  knock: 'Knock',
  rise: 'Rise',
  none: 'None',
}

/** General → Notifications. */
export function NotificationsPage() {
  const notify = useSetting(NOTIFICATIONS_SETTING).value
  const setNotify = useSetSetting(NOTIFICATIONS_SETTING)
  const sound = useSetting(SOUND_SETTING).value
  const setSound = useSetSetting(SOUND_SETTING)
  return (
    <>
      <Row
        title="Agent notifications"
        description="Show a macOS notification when a chat you aren’t looking at finishes or needs you."
      >
        <Switch
          label="Agent notifications"
          checked={notify}
          onChange={(on) => setNotify.mutate(on)}
        />
      </Row>
      <Row title="Completion sound" description="Played at the same moments.">
        <select
          aria-label="Completion sound"
          value={sound}
          onChange={(event) => {
            const next = CompletionSound.parse(event.target.value)
            setSound.mutate(next)
            window.api.previewSound(next)
          }}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          {COMPLETION_SOUNDS.map((name) => (
            <option key={name} value={name}>
              {SOUND_NAMES[name]}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={sound === 'none'}
          onClick={() => window.api.previewSound(sound)}
          className={BUTTON}
        >
          Play
        </button>
      </Row>
    </>
  )
}
