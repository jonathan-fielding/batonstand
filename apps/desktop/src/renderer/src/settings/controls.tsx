import type { SettingKeyOf } from '@batonstand/protocol'
import { type ReactNode, useState } from 'react'
import { useSetSetting, useSetting } from '../settings.ts'
import { BUTTON, Switch } from '../ui.tsx'

/** A settings row: title and description on the left, the control on the right. */
export function Row({
  title,
  description,
  children,
}: {
  title: string
  description: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex items-start gap-6 border-b border-border py-4 last:border-b-0">
      <div className="min-w-48 flex-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <div className="mt-1 text-sm text-fg-muted select-text">{description}</div>
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  )
}

/** A text setting, saved with its own button. */
export function TextSetting({
  settingKey,
  label,
  placeholder,
  rows,
  problem,
}: {
  settingKey: SettingKeyOf<string>
  label: string
  placeholder: string
  /** More than one: a text area. */
  rows?: number
  /** Why a value can't be saved. */
  problem?: (value: string) => string | undefined
}) {
  const query = useSetting(settingKey)
  const set = useSetSetting(settingKey)
  const stored = query.value
  /** What's being typed; null shows the stored value. */
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? stored
  const wrong = problem?.(value)
  const field = {
    'aria-label': label,
    value,
    placeholder,
    spellCheck: false,
    disabled: query.isPending,
    className: 'w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text',
  }
  return (
    <form
      className={`flex gap-2 ${rows ? 'flex-col items-end' : 'flex-wrap items-center justify-end'}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (wrong) return
        set.mutate(value)
        setDraft(null)
      }}
    >
      {rows ? (
        <textarea {...field} rows={rows} onChange={(event) => setDraft(event.target.value)} />
      ) : (
        <input {...field} onChange={(event) => setDraft(event.target.value)} />
      )}
      <button
        type="submit"
        aria-label={`Save ${label.toLowerCase()}`}
        disabled={Boolean(wrong) || value === stored}
        className={BUTTON}
      >
        Save
      </button>
      {wrong && (
        <span role="alert" className="w-full text-right text-xs text-danger">
          {wrong}
        </span>
      )}
    </form>
  )
}

/** A setting that's on or off. */
export function Toggle({
  settingKey,
  label,
}: {
  settingKey: SettingKeyOf<boolean>
  label: string
}) {
  const on = useSetting(settingKey).value
  const set = useSetSetting(settingKey)
  return <Switch label={label} checked={on} onChange={(on) => set.mutate(on)} />
}
