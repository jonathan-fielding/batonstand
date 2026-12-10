import { AGENT_LABELS, type AgentType } from '@batonstand/protocol'
import { useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'

export type SwitchKind = 'new' | 'summary' | 'transcript'

/**
 * Asked when someone picks the other agent's model in a chat that already has messages: the
 * conversation can't change agent, so it says how much of it the new chat gets, and what that
 * costs.
 */
export function AgentSwitchDialog({
  from,
  to,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  from: AgentType
  to: AgentType
  busy: boolean
  error: string | undefined
  onConfirm: (kind: SwitchKind) => void
  onCancel: () => void
}) {
  const [kind, setKind] = useState<SwitchKind>('summary')
  const options: { kind: SwitchKind; title: string; detail: string }[] = [
    {
      kind: 'new',
      title: 'Start a new chat',
      detail: `${AGENT_LABELS[to]} starts fresh and knows nothing of this chat. Costs the least.`,
    },
    {
      kind: 'summary',
      title: 'Hand over a summary',
      detail: `${AGENT_LABELS[from]} first writes a handoff document in this chat (one more turn), and ${AGENT_LABELS[to]} starts from it. A moderate cost.`,
    },
    {
      kind: 'transcript',
      title: 'Hand over the whole conversation',
      detail: `${AGENT_LABELS[to]} starts with the full transcript as a file, so it has everything that was said and done. Costs the most.`,
    },
  ]
  return (
    <ConfirmDialog
      title={`Continue with ${AGENT_LABELS[to]}`}
      confirmLabel={busy ? 'Working…' : `Continue with ${AGENT_LABELS[to]}`}
      busy={busy}
      error={error}
      fields
      onConfirm={() => onConfirm(kind)}
      onCancel={onCancel}
    >
      <p className="text-fg-muted">
        A chat keeps the agent it started with, so this opens a new chat. How much of this one
        should {AGENT_LABELS[to]} get?
      </p>
      <fieldset className="flex flex-col gap-2" disabled={busy}>
        <legend className="sr-only">What the new chat starts with</legend>
        {options.map((option) => (
          <label
            key={option.kind}
            className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 ${kind === option.kind ? 'border-accent bg-accent/10' : 'border-border hover:bg-fg/5'}`}
          >
            <input
              type="radio"
              name="agent-switch"
              className="mt-1"
              checked={kind === option.kind}
              onChange={() => setKind(option.kind)}
            />
            <span>
              <span className="block font-medium">{option.title}</span>
              <span className="block text-fg-muted">{option.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {busy && kind === 'summary' && (
        <p className="text-fg-muted">
          Waiting for {AGENT_LABELS[from]} to write the handoff. This can take a minute.
        </p>
      )}
    </ConfirmDialog>
  )
}
