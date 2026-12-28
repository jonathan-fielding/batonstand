import { COPILOT_HIDDEN_MODELS_SETTING } from '@batonstand/protocol'
import { useCopilotStatus, useSetSetting, useSetting } from '../settings.ts'
import { BUTTON } from '../ui.tsx'

import { Row } from './controls.tsx'

/** Agents & environment → GitHub Copilot: whether it's found, and which of its models to offer. */
export function CopilotPage() {
  const { status, asking, refresh } = useCopilotStatus(true)
  const hidden = useSetting(COPILOT_HIDDEN_MODELS_SETTING).value
  const setHidden = useSetSetting(COPILOT_HIDDEN_MODELS_SETTING)
  const installed = status.executable !== null
  const signedIn = installed && status.problem === null
  const toggle = (id: string, on: boolean) =>
    setHidden.mutate(on ? hidden.filter((one) => one !== id) : [...hidden, id])
  return (
    <>
      <Row
        title="Copilot CLI"
        description={
          asking && !installed ? (
            'Looking for it…'
          ) : installed ? (
            <>
              Found at <code className="break-all">{status.executable}</code>.
            </>
          ) : (
            <>
              Not found. Run <code>gh copilot</code> once in a terminal to download it, or install
              it from github.com/features/copilot/cli.
            </>
          )
        }
      >
        <button type="button" disabled={asking} onClick={refresh} className={BUTTON}>
          {asking ? 'Checking…' : 'Check again'}
        </button>
      </Row>
      <Row
        title="Sign-in"
        description={
          !installed
            ? 'Needs the CLI first.'
            : signedIn
              ? 'Signed in; Copilot answered with your account’s models.'
              : `${status.problem} Run \`copilot login\` in a terminal, then check again.`
        }
      />
      <Row
        title="Models"
        description={
          signedIn
            ? 'The models your Copilot account offers. Untick one to leave it out of the model pickers. A model your account gains later is on until you untick it.'
            : 'Your account’s models show here once Copilot is found and signed in.'
        }
      />
      {signedIn && (
        <ul aria-label="Copilot models" className="flex flex-col">
          {status.models.map((model) => (
            <li key={model.id} className="border-b border-border last:border-b-0">
              <label className="flex items-center gap-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={!hidden.includes(model.id)}
                  onChange={(event) => toggle(model.id, event.target.checked)}
                />
                <span>{model.label}</span>
                <span className="text-xs text-fg-muted">{model.id}</span>
              </label>
            </li>
          ))}
          {status.models.length === 0 && (
            <li className="py-2 text-sm text-fg-muted">Copilot offered no models.</li>
          )}
        </ul>
      )}
    </>
  )
}
