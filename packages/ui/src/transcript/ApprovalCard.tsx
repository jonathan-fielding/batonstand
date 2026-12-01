import {
  type AgentQuestion,
  type ApprovalDecision,
  type ApprovalRequest,
  type ApprovalResponse,
  EXTENSION_SERVER_PREFIX,
} from '@batonstand/protocol'
import { ClipboardList, MessageCircleQuestion, ShieldQuestion } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Markdown } from './Markdown.tsx'
import { browserDetail, genericDetail, humanToolName } from './tools.tsx'

export interface ApprovalCardProps {
  request: ApprovalRequest
  onRespond: (response: ApprovalResponse) => void
}

/** What waits for the user above the composer: a tool approval, a plan, or questions. */
export function ApprovalCard({ request, onRespond }: ApprovalCardProps) {
  if (request.kind === 'plan') return <PlanCard request={request} onRespond={onRespond} />
  if (request.kind === 'question') return <QuestionCard request={request} onRespond={onRespond} />
  return (
    <ToolApprovalCard
      request={request}
      onDecide={(decision) => onRespond({ kind: 'tool', decision })}
    />
  )
}

/** What the tool will do, in a line or a short block: the command, the file, or its input. */
function approvalDetail(request: ApprovalRequest): string | undefined {
  const input = (request.input ?? {}) as Record<string, unknown>
  const browser = browserDetail(request.toolName, input)
  if (browser) return browser
  if (typeof input.command === 'string') return input.command
  const path = input.file_path ?? input.notebook_path
  if (typeof path === 'string') return path
  // An extension's tool may send what it's given elsewhere, so all of it is shown.
  if (request.toolName.startsWith(`mcp__${EXTENSION_SERVER_PREFIX}`)) return everything(input)
  return genericDetail(input)
}

/** Every argument on a line of its own, with a value's further lines set in beneath it. */
function everything(input: Record<string, unknown>): string | undefined {
  const lines = Object.entries(input).map(([name, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return `${name}: ${String(text).replace(/\r\n?|\n/g, '\n    ')}`
  })
  return lines.length > 0 ? lines.join('\n') : undefined
}

/** "Claude wants to run a command", "… edit a file", or "… use <tool>". */
function approvalTitle(toolName: string): string {
  const action: Record<string, string> = {
    Bash: 'run a command',
    Edit: 'edit a file',
    MultiEdit: 'edit a file',
    Write: 'write a file',
    NotebookEdit: 'edit a notebook',
    WebFetch: 'fetch a web page',
    WebSearch: 'search the web',
  }
  if (toolName.includes('__browser_')) {
    return `Claude wants to ${humanToolName(toolName).toLowerCase().replace('open in preview', 'open a page in the preview')}`
  }
  return `Claude wants to ${action[toolName] ?? `use ${humanToolName(toolName)}`}`
}

const BUTTON =
  'rounded-md border border-border px-2.5 py-1 text-sm hover:bg-fg/5 focus-visible:outline-2 focus-visible:outline-accent'

/** Focuses the card when it shows, unless the user is typing. */
function useFocusOnShow() {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!typing()) ref.current?.focus()
  }, [])
  return ref
}

const CARD =
  'flex flex-col gap-2 rounded-lg border border-accent/50 bg-bg-elevated p-3 text-sm outline-none focus:border-accent'
const PRIMARY =
  'rounded-md bg-accent px-2.5 py-1 text-sm text-on-accent hover:opacity-90 disabled:opacity-40'

/**
 * A plan to approve: ⇧⌘↵ approves it; feedback (⌘↵ in the box) sends it back to
 * be revised, still in plan mode.
 */
function PlanCard({ request, onRespond }: ApprovalCardProps) {
  const ref = useFocusOnShow()
  const [feedback, setFeedback] = useState('')
  const approve = () => onRespond({ kind: 'plan', approved: true })
  const sendFeedback = () => {
    if (feedback.trim()) onRespond({ kind: 'plan', approved: false, feedback: feedback.trim() })
  }
  return (
    <section
      ref={ref}
      aria-label="Approve the plan?"
      data-testid="approval"
      data-kind="plan"
      data-request-id={request.requestId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes ⇧⌘↵ itself
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.shiftKey && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          approve()
        }
      }}
      className={CARD}
    >
      <p className="flex items-center gap-2 font-medium">
        <ClipboardList className="size-4 text-accent" aria-hidden />
        Claude has a plan
      </p>
      <Markdown
        text={request.plan ?? ''}
        className="max-h-96 overflow-y-auto rounded-md border border-border p-3 select-text"
      />
      <div className="flex items-start gap-2">
        <textarea
          aria-label="Feedback on the plan"
          placeholder="Or tell Claude what to change…"
          value={feedback}
          onChange={(event) => setFeedback(event.target.value)}
          onKeyDown={(event) => {
            const command = (event.metaKey || event.ctrlKey) && !event.altKey
            if (event.key === 'Enter' && command && !event.shiftKey) {
              event.preventDefault()
              sendFeedback()
            }
          }}
          rows={2}
          className="min-w-0 flex-1 resize-none rounded-md border border-border bg-bg px-2 py-1 text-sm outline-none focus:border-accent"
        />
        <div className="flex flex-col gap-1">
          <button type="button" className={PRIMARY} onClick={approve}>
            Approve plan <kbd className="opacity-70">⇧⌘↵</kbd>
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={!feedback.trim()}
            onClick={sendFeedback}
          >
            Send feedback <kbd className="text-fg-muted">⌘↵</kbd>
          </button>
        </div>
      </div>
    </section>
  )
}

const OTHER = '__other__'

/**
 * Questions from the agent (AskUserQuestion): pick an option (or several), or
 * write your own; ⌘↵ sends the answers. Skipping leaves them unanswered.
 */
function QuestionCard({ request, onRespond }: ApprovalCardProps) {
  const ref = useFocusOnShow()
  const questions: AgentQuestion[] = request.questions ?? []
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const answerFor = (q: AgentQuestion): string => {
    const labels = (picked[q.question] ?? []).map((label) =>
      label === OTHER ? (other[q.question] ?? '').trim() : label,
    )
    return labels.filter(Boolean).join(', ')
  }
  const complete = questions.every((q) => answerFor(q) !== '')
  const submit = () => {
    if (!complete) return
    onRespond({
      kind: 'question',
      answers: Object.fromEntries(questions.map((q) => [q.question, answerFor(q)])),
    })
  }
  const toggle = (q: AgentQuestion, label: string) =>
    setPicked((state) => {
      const current = state[q.question] ?? []
      if (!q.multiSelect) return { ...state, [q.question]: [label] }
      return {
        ...state,
        [q.question]: current.includes(label)
          ? current.filter((l) => l !== label)
          : [...current, label],
      }
    })
  return (
    <section
      ref={ref}
      aria-label="Claude has a question"
      data-testid="approval"
      data-kind="question"
      data-request-id={request.requestId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes ⌘↵ itself
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey) {
          event.preventDefault()
          submit()
        }
      }}
      className={CARD}
    >
      <p className="flex items-center gap-2 font-medium">
        <MessageCircleQuestion className="size-4 text-accent" aria-hidden />
        {questions.length === 1 ? 'Claude has a question' : 'Claude has some questions'}
      </p>
      {questions.map((q) => {
        const type = q.multiSelect ? 'checkbox' : 'radio'
        const chosen = picked[q.question] ?? []
        return (
          <fieldset key={q.question} className="flex flex-col gap-1">
            <legend className="mb-1">
              {q.header && (
                <span className="mr-2 rounded bg-fg/10 px-1.5 py-0.5 text-xs">{q.header}</span>
              )}
              {q.question}
            </legend>
            {q.options.map((option) => (
              <label key={option.label} className="flex items-start gap-2">
                <input
                  type={type}
                  name={q.question}
                  checked={chosen.includes(option.label)}
                  onChange={() => toggle(q, option.label)}
                  className="mt-1"
                />
                <span>
                  {option.label}
                  {option.description && (
                    <span className="block text-xs text-fg-muted">{option.description}</span>
                  )}
                </span>
              </label>
            ))}
            <label className="flex items-center gap-2">
              <input
                type={type}
                name={q.question}
                aria-label={`Other answer to: ${q.question}`}
                checked={chosen.includes(OTHER)}
                onChange={() => toggle(q, OTHER)}
              />
              <input
                type="text"
                aria-label={`Your own answer to: ${q.question}`}
                placeholder="Other…"
                value={other[q.question] ?? ''}
                onChange={(event) => {
                  setOther((state) => ({ ...state, [q.question]: event.target.value }))
                  if (!chosen.includes(OTHER)) toggle(q, OTHER)
                }}
                className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-0.5 text-sm outline-none focus:border-accent"
              />
            </label>
          </fieldset>
        )
      })}
      <div className="flex items-center gap-2">
        <button type="button" className={PRIMARY} disabled={!complete} onClick={submit}>
          Answer <kbd className="opacity-70">⌘↵</kbd>
        </button>
        <button
          type="button"
          className={BUTTON}
          onClick={() => onRespond({ kind: 'question', answers: null })}
        >
          Skip
        </button>
      </div>
    </section>
  )
}

/** Whether the user is typing something, which an approval shouldn't take the focus from. */
function typing(): boolean {
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body) return false
  const editable =
    active.isContentEditable || active.tagName === 'TEXTAREA' || active.tagName === 'INPUT'
  return editable && (active.textContent ?? (active as HTMLInputElement).value ?? '').trim() !== ''
}

/**
 * A tool call waiting for the user: ↵ allows, ⌫ denies, ⌘↵ always allows (an
 * allow rule in the repository's local Claude Code settings). It takes the focus when it shows,
 * unless the user is in the middle of typing.
 */
function ToolApprovalCard({
  request,
  onDecide,
}: {
  request: ApprovalRequest
  onDecide: (decision: ApprovalDecision) => void
}) {
  const ref = useFocusOnShow()
  const detail = approvalDetail(request)
  const always = request.alwaysAllowRule
  return (
    <section
      ref={ref}
      aria-label={`Approve ${humanToolName(request.toolName)}?`}
      data-testid="approval"
      data-request-id={request.requestId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the card takes ↵ / ⌫ / ⌘↵ itself
      tabIndex={0}
      onKeyDown={(event) => {
        // ⌥ shortcuts are the menu's.
        if (event.target !== event.currentTarget || event.altKey) return
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          if (always) onDecide('always_allow')
        } else if (event.key === 'Enter') onDecide('allow')
        // With ⌘ or ⇧ it's a shortcut, such as ⇧⌘⌫ to stop Claude.
        else if (
          (event.key === 'Backspace' || event.key === 'Delete') &&
          !(event.metaKey || event.ctrlKey || event.shiftKey)
        )
          onDecide('deny')
        else return
        event.preventDefault()
      }}
      className="flex flex-col gap-2 rounded-lg border border-accent/50 bg-bg-elevated p-3 text-sm outline-none focus:border-accent"
    >
      <p className="flex items-center gap-2 font-medium">
        <ShieldQuestion className="size-4 text-accent" aria-hidden />
        {approvalTitle(request.toolName)}
      </p>
      {request.note && <p className="text-fg-muted">{request.note}</p>}
      {detail && (
        <pre className="max-h-40 overflow-auto rounded bg-fg/5 px-2 py-1 font-mono text-xs break-words whitespace-pre-wrap select-text">
          {detail}
        </pre>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} onClick={() => onDecide('allow')}>
          Allow <kbd className="text-fg-muted">↵</kbd>
        </button>
        <button type="button" className={BUTTON} onClick={() => onDecide('deny')}>
          Deny <kbd className="text-fg-muted">⌫</kbd>
        </button>
        {request.isEdit && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => onDecide('allow_edits_for_session')}
          >
            Allow edits this session
          </button>
        )}
        {request.hasSessionSuggestions && !request.isEdit && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => onDecide('allow_with_permissions')}
          >
            Allow for this session
          </button>
        )}
        {always && (
          <button
            type="button"
            className={BUTTON}
            title={`Saves "${always}" to this repository's .claude/settings.local.json, for all its workspaces`}
            onClick={() => onDecide('always_allow')}
          >
            Always allow <code className="text-xs">{always}</code>{' '}
            <kbd className="text-fg-muted">⌘↵</kbd>
          </button>
        )}
      </div>
    </section>
  )
}
