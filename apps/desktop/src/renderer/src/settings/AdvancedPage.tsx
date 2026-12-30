import {
  CLAUDE_EXECUTABLE_SETTING,
  DEFAULT_SCROLLBACK,
  MAX_SCROLLBACK,
  MIN_SCROLLBACK,
  parseScrollback,
  TERMINAL_SCROLLBACK_SETTING,
} from '@batonstand/protocol'
import { useState } from 'react'
import { useSetSetting, useSetting } from '../settings.ts'
import { BUTTON } from '../ui.tsx'

import { Row, TextSetting } from './controls.tsx'

/** Settings → Advanced. */
export function AdvancedPage() {
  const stored = useSetting(TERMINAL_SCROLLBACK_SETTING).data
  const set = useSetSetting(TERMINAL_SCROLLBACK_SETTING)
  const current = parseScrollback(stored)
  const [draft, setDraft] = useState<string | null>(null)
  const typed = draft ?? String(current)
  const number = Number(typed)
  const wrong =
    !Number.isInteger(number) || number < MIN_SCROLLBACK || number > MAX_SCROLLBACK
      ? `Use a whole number from ${MIN_SCROLLBACK.toLocaleString()} to ${MAX_SCROLLBACK.toLocaleString()}.`
      : undefined
  return (
    <>
      <Row
        title="Claude Code executable"
        description={
          <>
            The <code>claude</code> program to run for chats. Leave it empty to use the one found on
            your PATH, then in the usual install places. If the path can’t be run, chats say so
            instead of falling back.
          </>
        }
      >
        <TextSetting
          settingKey={CLAUDE_EXECUTABLE_SETTING}
          label="Claude Code executable"
          placeholder="/usr/local/bin/claude"
          problem={(value) =>
            value.trim() !== '' && !value.trim().startsWith('/')
              ? 'Give the full path, starting with “/”.'
              : undefined
          }
        />
      </Row>
      <Row
        title="Terminal scrollback"
        description={`How many lines of history each terminal keeps (${DEFAULT_SCROLLBACK.toLocaleString()} to start with). Applies to terminals opened afterwards.`}
      >
        <form
          className="flex flex-wrap items-center justify-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (wrong) return
            set.mutate(number)
            setDraft(null)
          }}
        >
          <input
            type="number"
            aria-label="Terminal scrollback lines"
            value={typed}
            min={MIN_SCROLLBACK}
            max={MAX_SCROLLBACK}
            step={500}
            onChange={(event) => setDraft(event.target.value)}
            className="w-32 rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text"
          />
          <button
            type="submit"
            aria-label="Save terminal scrollback"
            disabled={Boolean(wrong) || number === current}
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
      </Row>
    </>
  )
}
