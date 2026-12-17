import { type ExtensionDialog, unwrap } from '@batonstand/protocol'
import { useEffect, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { type AskedDialog, useExtensionDialogs } from './extension-dialogs.ts'
import { LinkedText } from './LinkedText.tsx'

type Field = ExtensionDialog['fields'][number]

const INPUT = 'w-full rounded-md border border-border bg-bg px-2 py-1 select-text'

const fieldId = (field: Field) => `extension-field-${field.id}`

const startingValue = ({ type, value, options = [] }: Field) => {
  if (type !== 'select') return value ?? ''
  return options.find((option) => option.value === value)?.value ?? options[0]?.value ?? ''
}

type Option = { value: string; label: string }

/** A select the user types into: what fits is asked of the extension as they pause. */
function SearchSelect({
  dialogId,
  field,
  shared,
  value,
  onChange,
}: {
  dialogId: string
  field: Field
  shared: Record<string, unknown>
  value: string
  onChange: (value: string) => void
}) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Option[]>()
  const [failure, setFailure] = useState<string>()
  /** What was chosen, kept as it may not be among what's found next. */
  const [chosen, setChosen] = useState<Option>()
  const initial = field.options ?? []

  useEffect(() => {
    if (!query.trim()) {
      setFound(undefined)
      setFailure(undefined)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      window.api
        .invoke('extensions.searchDialog', {
          id: dialogId,
          field: field.id,
          query: query.trim(),
        })
        .then((reply) => {
          if (stale) return
          setFound(unwrap(reply).options)
          setFailure(undefined)
        })
        .catch((error: Error) => {
          if (!stale) setFailure(error.message)
        })
    }, 300)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query, dialogId, field.id])

  const shown = found ?? initial
  const options =
    chosen && chosen.value !== '' && !shown.some((one) => one.value === chosen.value)
      ? [...shown, chosen]
      : shown
  return (
    <>
      <input
        type="search"
        className={INPUT}
        placeholder="Type to search"
        aria-label={`Search ${field.label}`}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Return here searches, it doesn't confirm.
          if (event.key === 'Enter') event.preventDefault()
        }}
      />
      {failure && <p className="text-xs text-danger">{failure}</p>}
      {found?.length === 0 && <p className="text-xs text-fg-muted">Nothing fits.</p>}
      <select
        {...shared}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
          setChosen(options.find((one) => one.value === event.target.value))
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </>
  )
}

/** The word being typed: what follows the last comma or line break. */
const lastWord = (text: string) =>
  text.slice(Math.max(text.lastIndexOf(','), text.lastIndexOf('\n')) + 1)

/** A text field that suggests, once 3 letters of the last word are typed, what fits it. */
function SuggestText({
  dialogId,
  field,
  shared,
  value,
  onChange,
}: {
  dialogId: string
  field: Field
  shared: Record<string, unknown>
  value: string
  onChange: (value: string) => void
}) {
  const [found, setFound] = useState<Option[]>([])
  const word = lastWord(value).trim()

  useEffect(() => {
    if (word.length < 3) {
      setFound([])
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      window.api
        .invoke('extensions.searchDialog', {
          id: dialogId,
          field: field.id,
          query: word,
        })
        .then((reply) => {
          if (!stale) setFound(unwrap(reply).options)
        })
        .catch(() => {
          if (!stale) setFound([])
        })
    }, 250)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [word, dialogId, field.id])

  const pick = (option: Option) => {
    const cut = Math.max(value.lastIndexOf(','), value.lastIndexOf('\n')) + 1
    const before = value.slice(0, cut)
    onChange(`${before}${before ? ' ' : ''}${option.value}, `.replace(/^\s+/, ''))
    setFound([])
  }

  return (
    <>
      <input
        {...shared}
        type="text"
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(event) => {
          // Return takes the first suggestion rather than confirming.
          const [first] = found
          if (event.key === 'Enter' && first) {
            event.preventDefault()
            pick(first)
          }
        }}
      />
      {found.length > 0 && (
        <ul
          aria-label={`Suggestions for ${field.label}`}
          className="max-h-40 overflow-y-auto rounded-md border border-border bg-bg-elevated"
        >
          {found.map((option) => (
            <li key={option.value}>
              <button
                type="button"
                className="w-full px-2 py-1 text-left hover:bg-fg/10"
                onClick={() => pick(option)}
              >
                {option.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function Input({
  dialogId,
  field,
  value,
  onChange,
}: {
  dialogId: string
  field: Field
  value: string
  onChange: (value: string) => void
}) {
  const shared = {
    id: fieldId(field),
    name: field.id,
    value,
    required: field.required,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    className: INPUT,
  }
  if (field.type === 'multiline') {
    // Taller when it starts with more to read.
    const lines = field.value?.split('\n').length ?? 0
    return <textarea {...shared} rows={Math.min(12, Math.max(4, lines))} />
  }
  if (field.type === 'select' && field.search) {
    return (
      <SearchSelect
        dialogId={dialogId}
        field={field}
        shared={shared}
        value={value}
        onChange={onChange}
      />
    )
  }
  if (field.type === 'select') {
    return (
      <select {...shared}>
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  }
  if (field.search && (field.type ?? 'text') === 'text') {
    return (
      <SuggestText
        dialogId={dialogId}
        field={field}
        shared={shared}
        value={value}
        onChange={onChange}
      />
    )
  }
  return (
    <input
      {...shared}
      type={field.type === 'password' ? 'password' : 'text'}
      autoComplete="off"
      spellCheck={false}
    />
  )
}

/**
 * An extension's form, named as its own so it can't pass for the app asking; or the app's own
 * question about one.
 */
function Asked({ asked: { id, name, dialog, fromApp } }: { asked: AskedDialog }) {
  const close = useExtensionDialogs((state) => state.close)
  const [values, setValues] = useState(() =>
    Object.fromEntries(dialog.fields.map((field) => [field.id, startingValue(field)])),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const missing = dialog.fields.some((f) => f.required && !values[f.id]?.trim())

  async function answer(given: Record<string, string> | null) {
    setBusy(true)
    setError(undefined)
    try {
      unwrap(
        await window.api.invoke('extensions.answerDialog', {
          id,
          values: given,
        }),
      )
      close(id)
    } catch (failure) {
      // Cancelling always closes it: there may be nothing left to answer.
      if (given === null) close(id)
      else setError((failure as Error).message)
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={dialog.title}
      confirmLabel={dialog.confirmLabel ?? 'OK'}
      busy={busy}
      error={error}
      disabled={missing}
      cautious={fromApp}
      fields={dialog.fields.length > 0}
      onConfirm={() => void answer(values)}
      onCancel={() => void answer(null)}
    >
      {!fromApp && <p className="text-xs text-fg-muted">Asked by the {name} extension</p>}
      {dialog.message && (
        <p className="whitespace-pre-wrap break-words select-text">
          <LinkedText text={dialog.message} />
        </p>
      )}
      {dialog.fields.length > 0 && (
        <form
          className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy && !missing) void answer(values)
          }}
        >
          {dialog.fields.map((field) => (
            <div key={field.id} className="flex flex-col gap-1">
              <label htmlFor={fieldId(field)}>{field.label}</label>
              <Input
                dialogId={id}
                field={field}
                value={values[field.id] ?? ''}
                onChange={(value) => setValues((now) => ({ ...now, [field.id]: value }))}
              />
            </div>
          ))}
          {/* Return in a field confirms. */}
          <button type="submit" hidden />
        </form>
      )}
    </ConfirmDialog>
  )
}

/** One question at a time, whatever is on screen. */
export function ExtensionDialogs() {
  const first = useExtensionDialogs((state) => state.asked[0])
  return first ? <Asked key={first.id} asked={first} /> : null
}
