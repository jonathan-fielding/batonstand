import { type ReactNode, useState } from 'react'
import { Markdown } from './Markdown.tsx'
import type { AgentRun } from './model.ts'
import { CopyButton, MAX_OUTPUT } from './tools.tsx'

/** A sub-agent's report, as Markdown or as it was sent, with a button to copy it. */
function Report({ id, text }: { id: string; text: string }) {
  const [raw, setRaw] = useState(false)
  const cut = text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}…` : text
  return (
    <div className="flex flex-col gap-1" data-testid="agent-report">
      <div className="flex items-center gap-2">
        <p className="mr-auto text-xs text-fg-muted">Report</p>
        <button
          type="button"
          aria-pressed={raw}
          onClick={() => setRaw(!raw)}
          className="rounded border border-border px-2 py-0.5 text-xs text-fg-muted hover:text-fg"
        >
          {raw ? 'Formatted' : 'Raw'}
        </button>
        <CopyButton text={text} label="Copy" />
      </div>
      <div
        data-find={`${id}:report`}
        className="max-h-96 overflow-y-auto rounded-md border border-border p-3 select-text"
      >
        {raw ? (
          <pre className="font-mono text-xs leading-5 whitespace-pre-wrap break-words">{cut}</pre>
        ) : (
          <Markdown text={cut} />
        )}
      </div>
    </div>
  )
}

/** An open sub-agent card: what it was asked, what it did, and what it reported. */
export function AgentBody({
  id,
  prompt,
  run,
  children,
}: {
  id: string
  prompt: string
  run: AgentRun
  /** Its own transcript. */
  children: ReactNode
}) {
  return (
    <div
      data-testid="agent-body"
      className="mt-2 ml-2 flex flex-col gap-2 border-l border-border pl-4"
    >
      {prompt && (
        <div>
          <p className="text-xs text-fg-muted">Prompt</p>
          <p
            data-find={`${id}:prompt`}
            className="max-h-48 overflow-y-auto text-sm whitespace-pre-wrap select-text"
          >
            {prompt}
          </p>
        </div>
      )}
      {run.items.length > 0 && children}
      {run.report && <Report id={id} text={run.report} />}
      {run.status === 'working' && (
        <p className="text-xs text-fg-muted">
          {run.background ? 'Working in the background…' : 'Working…'}
        </p>
      )}
    </div>
  )
}
