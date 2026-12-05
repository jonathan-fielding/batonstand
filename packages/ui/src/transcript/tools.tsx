import { claudeModelLabel, readPlanFeedback, SESSION_TOOLS_SERVER } from '@batonstand/protocol'
import {
  Bot,
  CircleCheck,
  CircleDashed,
  CircleDot,
  ClipboardList,
  Copy,
  FilePen,
  FilePlus,
  FileText,
  FolderSearch,
  ListChecks,
  ListPlus,
  ListTodo,
  type LucideIcon,
  MessageCircleQuestion,
  Plug,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { CodeBlock } from './CodeBlock.tsx'
import {
  addedHunk,
  ChangeCounts,
  countChanges,
  DiffView,
  diffHunks,
  hunksFrom,
} from './DiffView.tsx'
import { languageForPath } from './highlight.ts'
import { Markdown } from './Markdown.tsx'
import type { ToolCall } from './model.ts'
import { plainMarkdown } from './plain-markdown.ts'

/** How a tool card shows a call. No `body` means it doesn't expand. */
export interface ToolView {
  icon: LucideIcon
  label: string
  detail?: ReactNode
  /** The detail's words, for find in chat. */
  detailText?: string
  /** The body's words, for find in chat. */
  text?: () => string
  /** Keep the detail visible while expanded (Read's file chip). */
  detailAlways?: boolean
  body?: () => ReactNode
  /** Starts open (a plan). */
  defaultOpen?: boolean
  /** A badge after the label, in place of the usual "Failed" / "Stopped". */
  status?: ReactNode
  /** The view shows its own error result (a plan's feedback isn't a failure). */
  ownsError?: boolean
}

/** Outputs past this are cut, with a note. */
export const MAX_OUTPUT = 100_000
/** Write shows this much of the new file before "Show more". */
export const WRITE_PREVIEW = 2_000

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined
const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined
const rec = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const basename = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path
const lineCount = (text: string) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length)
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function FileChip({ path }: { path: string }) {
  return (
    <span
      title={path}
      data-testid="file-chip"
      className="rounded border border-border bg-bg-elevated px-1.5 py-px font-mono text-xs text-fg"
    >
      {basename(path)}
    </span>
  )
}

/** Long output, cut at MAX_OUTPUT with a note. */
function Output({ text, className = '' }: { text: string; className?: string }) {
  const cut = text.length > MAX_OUTPUT
  return (
    <>
      <pre className={`font-mono text-xs leading-5 whitespace-pre-wrap break-all ${className}`}>
        {cut ? text.slice(0, MAX_OUTPUT) : text}
      </pre>
      {cut && (
        <p className="mt-2 text-xs text-fg-muted">
          Content truncated ({text.length.toLocaleString('en')} chars total)
        </p>
      )}
    </>
  )
}

function ShowMore({ children }: { children: (expanded: boolean) => ReactNode }) {
  const [more, setMore] = useState(false)
  return (
    <>
      {children(more)}
      <button
        type="button"
        className="mt-2 text-xs text-fg-muted underline"
        onClick={() => setMore(!more)}
      >
        {more ? 'Show less' : 'Show more'}
      </button>
    </>
  )
}

function bash(call: ToolCall): ToolView {
  const command = str(call.input.command) ?? ''
  const output = rec(call.result?.structured)
  const text = call.result
    ? [str(output.stdout), str(output.stderr)].filter(Boolean).join('\n') || call.result.text
    : ''
  return {
    icon: SquareTerminal,
    label: str(call.input.description) ?? 'Bash',
    detail: command && <span className="font-mono">{command}</span>,
    detailText: command,
    text: () =>
      `> ${command}\n${call.result && !call.result.isError ? text.replace(/^/gm, '> ') : ''}`,
    body: () => (
      <>
        <CodeBlock code={`> ${command}`} language="bash" />
        {call.result && !call.result.isError && text && (
          <Output text={text.replace(/^/gm, '> ')} className="mt-1 text-fg-muted" />
        )}
      </>
    ),
  }
}

/** Claude Code's Read result: `{type: 'text', file: {content, numLines, startLine}}`. */
function read(call: ToolCall): ToolView {
  const path = str(call.input.file_path) ?? str(call.input.notebook_path) ?? ''
  const result = rec(call.result?.structured)
  const file = rec(result.file)
  const image = result.type === 'image'
  let content = str(file.content)
  let first = num(file.startLine) ?? num(call.input.offset) ?? 1
  // Without a structured result, the text is `cat -n` style: "  12\tcode".
  if (content === undefined && call.result && !call.result.isError) {
    const lines = call.result.text.split('\n').map((line) => /^\s*(\d+)\t(.*)$/.exec(line))
    if (lines.length && lines.every(Boolean)) {
      first = Number(lines[0]?.[1])
      content = lines.map((m) => m?.[2] ?? '').join('\n')
    }
  }
  const count = num(file.numLines) ?? (content === undefined ? undefined : lineCount(content))
  const label = image
    ? 'Read image'
    : !call.result
      ? 'Reading'
      : count !== undefined
        ? `Read ${plural(count, 'line')}`
        : 'Read'
  return {
    icon: FileText,
    label,
    detail: path && <FileChip path={path} />,
    detailText: basename(path),
    text: () => content ?? call.result?.text ?? '',
    detailAlways: true,
    body:
      image || !call.result || call.result.isError
        ? undefined
        : () =>
            content === undefined ? (
              <Output text={call.result?.text ?? ''} />
            ) : (
              <CodeBlock code={content} language={languageForPath(path)} firstLine={first} />
            ),
  }
}

function grep(call: ToolCall): ToolView {
  const pattern = str(call.input.pattern) ?? ''
  const path = str(call.input.path)
  const glob = str(call.input.glob)
  const result = rec(call.result?.structured)
  const filenames = Array.isArray(result.filenames)
    ? result.filenames.filter((f) => typeof f === 'string')
    : []
  const mode = str(result.mode) ?? str(call.input.output_mode) ?? 'files_with_matches'
  const content = str(result.content)
  const matches =
    mode === 'content'
      ? (num(result.numMatches) ?? num(result.numLines))
      : mode === 'count'
        ? num(result.numMatches)
        : num(result.numFiles)
  const lines =
    content?.split('\n').filter(Boolean) ??
    (filenames.length ? filenames : call.result?.text.split('\n').filter(Boolean)) ??
    []
  const found =
    call.result && !call.result.isError
      ? plural(
          matches ?? lines.length,
          mode === 'files_with_matches' ? 'file' : 'match',
          mode === 'files_with_matches' ? 'files' : 'matches',
        )
      : undefined
  return {
    icon: Search,
    label: `Search for '${pattern}'${path ? ` in ${path}` : ''}${glob ? ` (include: ${glob})` : ''}`,
    detail: found,
    detailText: found,
    text: () => lines.join('\n'),
    body:
      call.result && !call.result.isError && lines.length
        ? () => (
            <div className="max-h-64 overflow-y-auto font-mono text-xs leading-5">
              {lines.map((line, n) => {
                const at = /^([^:\n]+):(\d+)([:-])(.*)$/.exec(line)
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity but their place
                  <div key={n} className="whitespace-pre-wrap break-all">
                    {at ? (
                      <>
                        <span className="text-accent" title={`${at[1]}:${at[2]}`}>
                          {at[1]}:{at[2]}
                          {at[3]}
                        </span>
                        {at[4]}
                      </>
                    ) : (
                      line
                    )}
                  </div>
                )
              })}
            </div>
          )
        : undefined,
  }
}

function glob(call: ToolCall): ToolView {
  const result = rec(call.result?.structured)
  const files = Array.isArray(result.filenames)
    ? result.filenames.filter((f): f is string => typeof f === 'string')
    : (call.result?.text.split('\n').filter(Boolean) ?? [])
  return {
    icon: FolderSearch,
    label: 'Glob',
    detail: str(call.input.pattern) && <span className="font-mono">{str(call.input.pattern)}</span>,
    detailText: str(call.input.pattern),
    text: () => files.join('\n'),
    body:
      call.result && !call.result.isError
        ? () => (
            <div className="max-h-64 overflow-y-auto font-mono text-xs leading-5">
              {files.length ? files.map((file) => <div key={file}>{file}</div>) : 'No files found'}
              {result.truncated === true && (
                <p className="mt-1 text-fg-muted">(Results are truncated)</p>
              )}
            </div>
          )
        : undefined,
  }
}

function edit(call: ToolCall): ToolView {
  const path = str(call.input.file_path) ?? ''
  const hunks =
    hunksFrom(call.result?.structured) ??
    diffHunks(String(call.input.old_string ?? ''), String(call.input.new_string ?? ''))
  return {
    icon: FilePen,
    label: 'Edit',
    detailText: basename(path),
    text: () => hunks.flatMap((hunk) => hunk.lines.map((line) => line.slice(1))).join('\n'),
    detail: path && (
      <span className="flex items-center gap-2">
        <FileChip path={path} />
        <ChangeCounts {...countChanges(hunks)} />
      </span>
    ),
    body: () => <DiffView hunks={hunks} className="max-h-80" />,
  }
}

function write(call: ToolCall): ToolView {
  const path = str(call.input.file_path) ?? ''
  const content = typeof call.input.content === 'string' ? call.input.content : ''
  const long = content.length > WRITE_PREVIEW
  return {
    icon: FilePlus,
    label: `Write ${plural(lineCount(content), 'line')}`,
    detail: path && <FileChip path={path} />,
    detailText: basename(path),
    text: () => content,
    body: () =>
      long ? (
        <ShowMore>
          {(more) => (
            <DiffView hunks={[addedHunk(more ? content : content.slice(0, WRITE_PREVIEW))]} />
          )}
        </ShowMore>
      ) : (
        <DiffView hunks={[addedHunk(content)]} />
      ),
  }
}

interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

const todoList = (value: unknown): Todo[] | undefined =>
  Array.isArray(value)
    ? value.filter(
        (t): t is Todo => typeof t === 'object' && t !== null && typeof t.content === 'string',
      )
    : undefined

/** The change a TodoWrite made, for its label and detail. */
export function todoChange(call: ToolCall): { label: string; detail: string; todos: Todo[] } {
  const result = rec(call.result?.structured)
  const todos = todoList(result.newTodos) ?? todoList(call.input.todos) ?? []
  const old = todoList(result.oldTodos)
  const done = todos.filter((t) => t.status === 'completed').length
  const progress = `${done}/${todos.length} completed`
  if (call.name === 'TodoRead') return { label: 'Todo list', detail: progress, todos }
  if (!old?.length)
    return { label: 'Todo list created', detail: plural(todos.length, 'todo'), todos }
  if (todos.length > 0 && done === todos.length) {
    return { label: 'Todo list completed', detail: progress, todos }
  }
  const was = (todo: Todo) => old.find((o) => o.content === todo.content)?.status
  const completed = todos.findIndex((t) => t.status === 'completed' && was(t) !== 'completed')
  if (completed >= 0) {
    return {
      label: 'Todo completed',
      detail: `${completed + 1}. ${todos[completed]?.content}`,
      todos,
    }
  }
  const started = todos.findIndex((t) => t.status === 'in_progress' && was(t) !== 'in_progress')
  if (started >= 0) {
    const todo = todos[started]
    return {
      label: 'Todo started',
      detail: `${started + 1}. ${todo?.activeForm || todo?.content}`,
      todos,
    }
  }
  return { label: 'Todo list updated', detail: progress, todos }
}

const TODO_ICONS = { completed: CircleCheck, in_progress: CircleDot, pending: CircleDashed }

function Checklist({ todos }: { todos: readonly Todo[] }) {
  return (
    <ul className="space-y-1 font-sans text-sm">
      {todos.map((todo, n) => {
        const Icon = TODO_ICONS[todo.status] ?? CircleDashed
        return (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: todos may repeat
            key={n}
            data-status={todo.status}
            className={`flex items-start gap-2 ${todo.status === 'completed' ? 'line-through opacity-60' : ''}`}
          >
            <Icon
              aria-label={todo.status.replace('_', ' ')}
              className={`mt-0.5 size-4 shrink-0 ${todo.status === 'in_progress' ? 'text-accent' : 'text-fg-muted'}`}
            />
            <span>{todo.content}</span>
          </li>
        )
      })}
    </ul>
  )
}

function todos(call: ToolCall): ToolView {
  const change = todoChange(call)
  return {
    icon: ListTodo,
    label: change.label,
    detail: change.detail,
    detailText: change.detail,
    text: () => change.todos.map((todo) => todo.content).join('\n'),
    body: () =>
      change.todos.length === 0 ? (
        <p className="text-fg-muted">No todos</p>
      ) : (
        <Checklist todos={change.todos} />
      ),
  }
}

/** Rows of a name and its value, for a task's details. */
function Facts({ facts }: { facts: readonly [name: string, value: string][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-sans text-sm">
      {facts.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-fg-muted">{name}</dt>
          <dd className="whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const factsText = (facts: readonly [string, string][]) =>
  facts.map(([name, value]) => `${name}\n${value}`).join('\n')

function taskCard(
  view: { icon: LucideIcon; label: string; detail?: string },
  facts: [string, string][],
): ToolView {
  return {
    ...view,
    detailText: view.detail,
    text: () => factsText(facts),
    body: facts.length ? () => <Facts facts={facts} /> : undefined,
  }
}

const words = (status: string) => status.replaceAll('_', ' ')
const taskIds = (value: unknown) =>
  Array.isArray(value) && value.length ? value.map((id) => `#${id}`).join(', ') : undefined
const given = (facts: [string, string | undefined][]) =>
  facts.filter((fact): fact is [string, string] => Boolean(fact[1]))

function taskCreate(call: ToolCall): ToolView {
  const task = rec(rec(call.result?.structured).task)
  const subject = str(task.subject) ?? str(call.input.subject) ?? ''
  return taskCard(
    { icon: ListPlus, label: call.result ? 'Task created' : 'Creating task', detail: subject },
    given([
      ['Subject', subject],
      ['Description', str(task.description) ?? str(call.input.description)],
      ['Task ID', str(task.id)],
    ]),
  )
}

function taskGet(call: ToolCall): ToolView {
  const result = rec(call.result?.structured)
  const task = rec(result.task)
  const subject = str(task.subject) ?? call.taskSubject ?? `Task #${call.input.taskId}`
  return taskCard(
    { icon: ListTodo, label: 'Task details', detail: subject },
    !call.result
      ? []
      : result.task === null
        ? [['Task', 'Not found']]
        : given([
            ['Subject', str(task.subject)],
            ['Status', str(task.status) && words(String(task.status))],
            ['Description', str(task.description)],
            ['Blocked by', taskIds(task.blockedBy)],
            ['Blocks', taskIds(task.blocks)],
          ]),
  )
}

/** TaskUpdate: what changed, in the label. */
function taskUpdate(call: ToolCall): ToolView {
  const { status, addBlocks, addBlockedBy, subject: renamed, taskId } = call.input
  const refused = rec(call.result?.structured).success === false
  const blockedBy = taskIds(addBlockedBy)
  const blocks = taskIds(addBlocks)
  const label = refused
    ? 'Task not updated'
    : status === 'in_progress'
      ? 'Task started'
      : status === 'completed'
        ? 'Task completed'
        : status === 'deleted'
          ? 'Task deleted'
          : status === 'pending'
            ? 'Task reset to pending'
            : blockedBy || blocks
              ? 'Task dependency added'
              : 'Task updated'
  const subject = str(renamed) ?? call.taskSubject
  const detail = blockedBy
    ? `Blocked by task ${blockedBy}`
    : blocks
      ? `Now blocks task ${blocks}`
      : (subject ?? `Task #${taskId}`)
  return taskCard(
    { icon: status === 'completed' ? CircleCheck : CircleDot, label, detail },
    given([
      ['Task ID', String(taskId ?? '')],
      ['Subject', subject],
      ['Status', str(status) && words(String(status))],
      ['Description', str(call.input.description)],
      ['Blocked by', blockedBy],
      ['Blocks', blocks],
      ['Problem', refused ? str(rec(call.result?.structured).error) : undefined],
    ]),
  )
}

function taskList(call: ToolCall): ToolView {
  const listed = rec(call.result?.structured).tasks
  const tasks: Todo[] = (Array.isArray(listed) ? listed : []).flatMap((each) => {
    const task = rec(each)
    const subject = str(task.subject)
    return subject
      ? [{ content: subject, status: (str(task.status) ?? 'pending') as Todo['status'] }]
      : []
  })
  const count = (status: Todo['status']) => tasks.filter((t) => t.status === status).length
  const active = tasks.find((t) => t.status === 'in_progress')
  const detail = !call.result
    ? undefined
    : (active?.content ?? `${count('completed')}/${tasks.length} completed`)
  const totals = `${count('pending')} pending, ${count('in_progress')} in progress, ${count('completed')} completed`
  return {
    icon: ListChecks,
    label: active ? 'Task in progress' : 'Task list',
    detail,
    detailText: detail,
    text: () => [totals, ...tasks.map((t) => t.content)].join('\n'),
    body: call.result
      ? () => (
          <div className="space-y-2 font-sans text-sm">
            <p className="text-fg-muted">{totals}</p>
            <Checklist todos={tasks} />
          </div>
        )
      : undefined,
  }
}

/** A sub-agent's card; the transcript draws its body, which holds a transcript of its own. */
function agent(call: ToolCall): ToolView {
  const type = str(call.input.subagent_type)
  const model = call.agent?.model
  const name = type && type !== 'general-purpose' ? type : 'Agent'
  const description = str(call.input.description) ?? ''
  return {
    icon: Bot,
    label: model ? `${name} • ${claudeModelLabel(model)}` : name,
    detail: description,
    detailText: description,
    detailAlways: true,
  }
}

const browserTool = (name: string) => `mcp__${SESSION_TOOLS_SERVER}__browser_${name}`

/**
 * What a call of one of the preview's tools does, in the call's own terms: the address, the
 * script, or each action with what it's done to, followed by the agent's word for it.
 */
export function browserDetail(name: string, input: Record<string, unknown>): string | undefined {
  if (!name.startsWith(browserTool(''))) return undefined
  if (name === browserTool('act') && Array.isArray(input.actions)) {
    return input.actions
      .map((raw) => {
        const action = rec(raw)
        const at = str(action.ref) ?? (action.x === undefined ? '' : `${action.x},${action.y}`)
        const given = str(action.text) ?? str(action.key) ?? str(action.value)
        const what = [str(action.action), at, given && JSON.stringify(given)]
          .filter(Boolean)
          .join(' ')
        return `${what} (${str(action.summary) ?? ''})`
      })
      .join('\n')
  }
  if (typeof input.port === 'number') return `localhost:${input.port}`
  return (
    str(input.expression) ??
    str(input.url) ??
    str(input.action) ??
    str(input.text) ??
    str(input.selectorRef)
  )
}

const HUMAN_NAMES: Record<string, string> = {
  [browserTool('open')]: 'Open in preview',
  [browserTool('tabs')]: 'List preview tabs',
  [browserTool('navigate')]: 'Go to a page',
  [browserTool('snapshot')]: 'Read the page',
  [browserTool('act')]: 'Use the page',
  [browserTool('screenshot')]: 'Take a screenshot',
  [browserTool('wait_for')]: 'Wait for the page',
  [browserTool('evaluate')]: 'Run a script in the page',
  ToolSearch: 'Search tools',
  Monitor: 'Start monitor',
  TaskStop: 'Stop task',
}

/**
 * "mcp__github__list_issues" and "mcp__batonstand__ListIssues" → "List issues"; other tools by
 * their own name in lower case.
 */
export function humanToolName(name: string): string {
  const human = HUMAN_NAMES[name]
  if (human) return human
  const mcp = /^mcp__.+?__(.+)$/.exec(name)
  if (!mcp?.[1]) return name.toLowerCase()
  const words = mcp[1]
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const DETAIL_KEYS = [
  'query',
  'url',
  'input',
  'page_id',
  'issue_id',
  'document_id',
  'project_id',
  'id',
  'path',
  'name',
]

/** The generic card's right detail: the first useful input, or compact JSON. */
export function genericDetail(input: Record<string, unknown>): string | undefined {
  for (const key of DETAIL_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value
    if (typeof value === 'number') return String(value)
  }
  const json = JSON.stringify(input)
  if (json === '{}') return undefined
  return json.length > 200 ? `${json.slice(0, 199)}…` : json
}

export function generic(call: ToolCall): ToolView {
  const mcp = call.name.startsWith('mcp__')
  const label = mcp || call.name in HUMAN_NAMES ? humanToolName(call.name) : call.name.toLowerCase()
  const browser = browserDetail(call.name, call.input)
  const [first, ...more] = browser?.split('\n') ?? []
  const actions = more.length > 0 ? `${first} +${more.length} more` : first
  const detail = actions ?? genericDetail(call.input)
  return {
    icon: mcp ? Plug : Wrench,
    label,
    detail: detail && <span className="font-mono">{detail}</span>,
    detailText: detail,
    text: () =>
      [
        mcp ? `Tool: ${call.name}` : '',
        'Input:',
        JSON.stringify(call.input, null, 2),
        call.result && !call.result.isError ? `Output:\n${call.result.text}` : '',
      ].join('\n'),
    body: () => (
      <div className="max-h-96 space-y-2 overflow-y-auto">
        {mcp && <p>Tool: {call.name}</p>}
        <div>
          <p className="text-fg-muted">Input:</p>
          <Output text={JSON.stringify(call.input, null, 2)} />
        </div>
        {call.result && !call.result.isError && (
          <div>
            <p className="text-fg-muted">Output:</p>
            {/* Pictures are drawn, so the words standing for them go. */}
            <Output
              text={
                call.result.images
                  ? call.result.text.replace(/\n?^\[image\]$/gm, '')
                  : call.result.text
              }
            />
            {call.result.images?.map((image, n) => (
              <img
                // biome-ignore lint/suspicious/noArrayIndexKey: a result's pictures don't move
                key={n}
                src={image}
                alt="What the tool saw"
                className="mt-2 max-w-full rounded border border-border"
              />
            ))}
          </div>
        )}
      </div>
    ),
  }
}

const BADGE = 'shrink-0 rounded-full px-2 py-0.5 text-xs'

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }
      className="flex items-center gap-1 rounded border border-border px-2 py-0.5 text-xs text-fg-muted hover:text-fg"
    >
      <Copy className="size-3" aria-hidden />
      {copied ? 'Copied' : label}
    </button>
  )
}

/** ExitPlanMode: "Propose plan", the plan as Markdown, open by default. */
function exitPlanMode(call: ToolCall): ToolView {
  const result = call.result
  // An approved plan also comes back with the result.
  const plan = str(call.input.plan) ?? str(rec(result?.structured).plan) ?? ''
  const feedback = result?.isError ? readPlanFeedback(result.text) : undefined
  const status = !result ? (
    <span className={`${BADGE} animate-pulse bg-accent/15 text-accent`}>Awaiting approval</span>
  ) : result.stopped ? (
    <span className={`${BADGE} bg-fg/10 text-fg-muted`}>Stopped</span>
  ) : result.isError ? (
    <span className={`${BADGE} bg-fg/10 text-fg-muted`}>
      {feedback ? 'Changes requested' : 'Not approved'}
    </span>
  ) : (
    <span className={`${BADGE} bg-success/15 text-success`}>Approved</span>
  )
  return {
    icon: ClipboardList,
    label: 'Propose plan',
    defaultOpen: true,
    ownsError: true,
    status,
    text: () => `${plainMarkdown(plan)}\n${feedback ?? ''}`,
    body: () => (
      <div className="flex flex-col gap-2">
        <div className="flex justify-end">
          <CopyButton text={plan} label="Copy plan" />
        </div>
        <Markdown text={plan} className="rounded-md border border-border p-3" />
        {feedback && (
          <p className="text-sm whitespace-pre-wrap" data-testid="plan-feedback">
            <span className="text-fg-muted">Your feedback: </span>
            {feedback}
          </p>
        )}
      </div>
    ),
  }
}

interface Question {
  question: string
  header?: string
}

/** The answers Claude Code reported back: `"question"="answer"` pairs. */
export function parseAnswers(text: string): Record<string, string> {
  const answers: Record<string, string> = {}
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)) {
    if (match[1] !== undefined && match[2] !== undefined) answers[match[1]] = match[2]
  }
  return answers
}

/** AskUserQuestion: "User input", a badge, each question and its answer. */
function askUserQuestion(call: ToolCall): ToolView {
  const questions = (Array.isArray(call.input.questions) ? call.input.questions : []).filter(
    (q): q is Question => typeof rec(q).question === 'string',
  )
  const result = call.result
  const structured = rec(rec(result?.structured).answers)
  const answers: Record<string, string> = {
    ...(result && !result.isError ? parseAnswers(result.text) : {}),
    ...Object.fromEntries(
      Object.entries(structured).filter((e): e is [string, string] => typeof e[1] === 'string'),
    ),
  }
  const status = !result ? (
    <span className={`${BADGE} animate-pulse bg-accent/15 text-accent`}>Awaiting response</span>
  ) : result.stopped ? (
    <span className={`${BADGE} bg-fg/10 text-fg-muted`}>Cancelled</span>
  ) : result.isError ? (
    <span className={`${BADGE} bg-fg/10 text-fg-muted`}>Not answered</span>
  ) : (
    <span className={`${BADGE} bg-success/15 text-success`}>Answered ✓</span>
  )
  const answered = Boolean(result && !result.isError && !result.stopped)
  return {
    icon: MessageCircleQuestion,
    label: 'User input',
    ownsError: true,
    status,
    detail: questions[0]?.question,
    detailText: questions[0]?.question,
    text: () =>
      answered
        ? questions.map((q) => `${q.question}\n${answers[q.question] ?? ''}`).join('\n')
        : '',
    body: answered
      ? () => (
          <dl className="flex flex-col gap-2 text-sm">
            {questions.map((q) => (
              <div key={q.question}>
                <dt className="text-fg-muted">{q.question}</dt>
                <dd>{answers[q.question] || 'No response'}</dd>
              </div>
            ))}
          </dl>
        )
      : undefined,
  }
}

const VIEWS: Record<string, (call: ToolCall) => ToolView> = {
  ExitPlanMode: exitPlanMode,
  AskUserQuestion: askUserQuestion,
  Bash: bash,
  Read: read,
  NotebookRead: read,
  Grep: grep,
  Glob: glob,
  Edit: edit,
  Write: write,
  TodoWrite: todos,
  TodoRead: todos,
  TaskCreate: taskCreate,
  TaskGet: taskGet,
  TaskUpdate: taskUpdate,
  TaskList: taskList,
  Agent: agent,
  Task: agent,
}

/** The card for a call: the tool's own, or the generic one (also when the tool's own fails). */
export function toolView(call: ToolCall): ToolView {
  const view = VIEWS[call.name]
  if (!view) return generic(call)
  try {
    return view(call)
  } catch {
    return generic(call)
  }
}
