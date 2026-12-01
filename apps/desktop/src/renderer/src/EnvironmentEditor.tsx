import {
  type EnvironmentVariables,
  parseEnvironmentVariables,
  problemWithVariableName,
  problemWithVariableValue,
} from '@batonstand/protocol'
import { useState } from 'react'
import { useSetSetting, useSetting } from './settings.ts'
import { BUTTON } from './ui.tsx'

const FIELD =
  'rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm font-mono select-text'

/** A value kept out of sight until asked for. */
const HIDDEN = '••••••••'

/**
 * The variables stored in a setting: a list with each value hidden until shown, and a form to
 * add one. With `inheritedKey`, the variables of that setting are listed below, read-only.
 */
export function EnvironmentEditor({
  settingKey,
  inheritedKey,
  inheritedFrom = 'your Environment settings',
}: {
  settingKey: string
  inheritedKey?: string
  inheritedFrom?: string
}) {
  const stored = useSetting(settingKey)
  const inherited = useSetting(inheritedKey ?? settingKey)
  const set = useSetSetting(settingKey)
  const variables = parseEnvironmentVariables(stored.data)
  const names = Object.keys(variables).sort()
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set())
  const [editing, setEditing] = useState<{ name: string; value: string } | null>(null)
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const wrongName = name === '' ? undefined : problemWithVariableName(name.trim())
  const wrongValue = problemWithVariableValue(value)

  const save = (next: EnvironmentVariables) => set.mutate(next)
  const remove = (gone: string) => {
    const { [gone]: _, ...rest } = variables
    save(rest)
  }
  const saveEdit = (which: string) => {
    if (!editing || problemWithVariableValue(editing.value)) return
    save({ ...variables, [which]: editing.value })
    setEditing(null)
  }
  const add = () => {
    const trimmed = name.trim()
    if (problemWithVariableName(trimmed) || problemWithVariableValue(value)) return
    save({ ...variables, [trimmed]: value })
    setName('')
    setValue('')
  }
  const toggle = (which: string) =>
    setShown((now) => {
      const next = new Set(now)
      if (!next.delete(which)) next.add(which)
      return next
    })

  const theirs = inheritedKey ? parseEnvironmentVariables(inherited.data) : {}
  const passedDown = Object.keys(theirs)
    .filter((one) => !(one in variables))
    .sort()

  return (
    <div className="flex flex-col gap-3">
      {names.length === 0 ? (
        <p className="text-sm text-fg-muted">
          No variables set. Add one to pass it to the processes Batonstand starts.
        </p>
      ) : (
        <ul aria-label="Variables" className="flex flex-col divide-y divide-border">
          {names.map((one) => {
            const current = variables[one] ?? ''
            const visible = shown.has(one)
            return (
              <li key={one} className="flex items-center gap-3 py-2">
                <span className="w-56 shrink-0 font-mono text-sm break-all select-text">{one}</span>
                {editing?.name === one ? (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <input
                      aria-label={`Value of ${one}`}
                      value={editing.value}
                      onChange={(event) => setEditing({ name: one, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') saveEdit(one)
                        if (event.key === 'Escape') setEditing(null)
                      }}
                      spellCheck={false}
                      className={`${FIELD} min-w-0 flex-1`}
                    />
                    <button type="button" className={BUTTON} onClick={() => saveEdit(one)}>
                      Save
                    </button>
                    <button type="button" className={BUTTON} onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 font-mono text-sm break-all text-fg-muted select-text">
                      {visible ? current || '(empty)' : HIDDEN}
                    </span>
                    <button
                      type="button"
                      className={BUTTON}
                      aria-pressed={visible}
                      aria-label={`${visible ? 'Hide' : 'Show'} ${one}`}
                      onClick={() => toggle(one)}
                    >
                      {visible ? 'Hide' : 'Show'}
                    </button>
                    <button
                      type="button"
                      className={BUTTON}
                      aria-label={`Edit ${one}`}
                      onClick={() => setEditing({ name: one, value: current })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={BUTTON}
                      aria-label={`Remove ${one}`}
                      onClick={() => remove(one)}
                    >
                      Remove
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {/* Not a form: on a repository's page this sits inside the form that saves the rest. */}
      <fieldset aria-label="Add a variable" className="flex min-w-0 flex-wrap items-start gap-2">
        <input
          aria-label="Variable name"
          value={name}
          placeholder="MY_VARIABLE"
          onChange={(event) => setName(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          onKeyDown={(event) => {
            if (event.key === 'Enter') add()
          }}
          className={`${FIELD} w-56`}
        />
        <input
          aria-label="Variable value"
          value={value}
          placeholder="Value (empty is fine)"
          onChange={(event) => setValue(event.target.value)}
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add()
          }}
          className={`${FIELD} min-w-48 flex-1`}
        />
        <button
          type="button"
          onClick={add}
          className={BUTTON}
          disabled={
            name.trim() === '' ||
            Boolean(problemWithVariableName(name.trim())) ||
            Boolean(wrongValue)
          }
        >
          {name.trim() in variables ? 'Replace' : 'Add'}
        </button>
        {(wrongName || wrongValue) && (
          <p role="alert" className="w-full text-xs text-danger">
            {wrongName ?? wrongValue}
          </p>
        )}
      </fieldset>
      {set.error && (
        <p role="alert" className="text-xs text-danger">
          {set.error.message}
        </p>
      )}

      {passedDown.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-fg-muted">Also passed on from {inheritedFrom}</h4>
          <ul aria-label="Inherited variables" className="flex flex-wrap gap-x-4 gap-y-1">
            {passedDown.map((one) => (
              <li key={one} className="font-mono text-xs text-fg-muted">
                {one}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
