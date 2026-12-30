import {
  ARTIFACTS_ENABLED_SETTING,
  ARTIFACTS_TAB_SETTING,
  type SettingKeyOf,
} from '@batonstand/protocol'
import { useArtifactsEnabled } from '../artifacts.ts'
import { useSelection } from '../selection.ts'
import { useSetSetting, useSetting } from '../settings.ts'
import { TemplateLibrary } from '../TemplateLibrary.tsx'
import { BUTTON, Switch } from '../ui.tsx'

import { Row } from './controls.tsx'

/** One of Artifacts' switches, on unless turned off. */
function ArtifactSwitch({
  setting,
  title,
  description,
  disabled,
}: {
  setting: SettingKeyOf<boolean>
  title: string
  description: string
  disabled?: boolean
}) {
  const on = useSetting(setting).value
  const set = useSetSetting(setting)
  return (
    <Row title={title} description={description}>
      <Switch label={title} checked={on} disabled={disabled} onChange={(on) => set.mutate(on)} />
    </Row>
  )
}

/** Agents & environment → Artifacts. */
export function ArtifactsSettingsPage() {
  const enabled = useArtifactsEnabled()
  const select = useSelection((state) => state.select)
  return (
    <>
      <ArtifactSwitch
        setting={ARTIFACTS_ENABLED_SETTING}
        title="Enable artifacts"
        description="Let agents publish pages, and show them in chats, tabs and on the Artifacts page. Chats already open lose the ability at once; what’s published is kept."
      />
      <ArtifactSwitch
        setting={ARTIFACTS_TAB_SETTING}
        title="Show Artifacts tab"
        description="In the right panel, beside the workspace’s files."
        disabled={!enabled}
      />
      <Row title="Published artifacts" description="From all your workspaces, on one page.">
        <button
          type="button"
          disabled={!enabled}
          onClick={() => select({ kind: 'artifacts' })}
          className={BUTTON}
        >
          Show
        </button>
      </Row>
      {enabled && <TemplateLibrary />}
    </>
  )
}
