import {
  agentTurnReason,
  type CheckpointFileChange,
  clearsConversation,
  fileRevert,
  isAgentTurnStart,
  type MessageAttachment,
  SESSION_TOOLS_SERVER,
  type SignInProblem,
  type StoredSessionEvent,
  sessionUsage,
  signInProblem,
  type TurnUsage,
} from '@batonstand/protocol'

/** A tool call with its result once it arrives (each tool_use pairs with its tool_result). */
export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  result?: ToolResult
  /** For `TaskGet` and `TaskUpdate`: the subject of the task they name, as known by then. */
  taskSubject?: string
  /** Set for a call that started a sub-agent. */
  agent?: AgentRun
}

/** A sub-agent's work, as far as Claude Code has told of it. */
export interface AgentRun {
  /** What it said and did, in order. */
  items: TranscriptItem[]
  status: 'working' | 'completed' | 'failed' | 'stopped'
  /** It runs while the chat carries on. */
  background?: boolean
  /** Its report, once it has one. */
  report?: string
  model?: string
  toolUses?: number
  durationMs?: number
}

/** The tools that start a sub-agent. */
export const isAgentTool = (name: string) => name === 'Agent' || name === 'Task'

export interface ToolResult {
  /** The result as text (the model's view). */
  text: string
  isError: boolean
  /** The user stopped the turn while this call ran (Claude Code rejects it). */
  stopped?: boolean
  /** Claude Code's structured `tool_use_result` (a patch, file contents, todos…), when given. */
  structured?: unknown
  /** Pictures in it, as `data:` addresses. */
  images?: string[]
}

export type TranscriptItem =
  | {
      kind: 'user'
      key: string
      index: number
      /** The message's id. */
      messageId: string
      text: string
      /** Sent into a turn that was already running. */
      steered?: boolean
      /** The extension that sent it, if the user didn't. */
      senderExtension?: string
      /** Files sent with it, such as review comments. */
      attachments?: MessageAttachment[]
    }
  | { kind: 'text'; key: string; index: number; text: string }
  | { kind: 'thinking'; key: string; index: number; text: string }
  | { kind: 'tool'; key: string; index: number; call: ToolCall }
  | {
      kind: 'error'
      key: string
      index: number
      text: string
      /** What the harness said, when `text` puts it in other words. */
      detail?: string
    }
  | { kind: 'compact'; key: string; index: number }
  /** Claude carried on by itself: something it left running in the background finished. */
  | { kind: 'resumed'; key: string; index: number }
  /** A `/clear`: the agent has nothing from before it. */
  | { kind: 'cleared'; key: string; index: number }
  | { kind: 'stopped'; key: string; index: number }
  /** The files a turn changed, from its end checkpoint. */
  | {
      kind: 'changes'
      key: string
      index: number
      turnId: string
      files: CheckpointFileChange[]
      /** The files whose changes the user has since undone. */
      undone: string[]
    }
  /** The user put a file back as it was before a turn. */
  | { kind: 'fileReverted'; key: string; index: number; path: string }
  | {
      kind: 'turnEnd'
      key: string
      index: number
      turnId?: string
      durationMs?: number
      usage?: TurnUsage
      endedAt: number
    }

interface ContentBlock {
  type?: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  source?: unknown
  is_error?: boolean
}

interface Payload {
  type?: string
  subtype?: string
  parent_tool_use_id?: string | null
  message?: { content?: unknown }
  tool_use_result?: unknown
  is_error?: boolean
  errors?: unknown
  result?: unknown
  duration_ms?: number
  error?: unknown
  tool_use_id?: string
  status?: string
  summary?: string
  usage?: unknown
}

/**
 * Whether two items, or anything in them, say the same. Whatever came straight from an event is
 * the same object each time, so this seldom looks far.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(
    (key) =>
      key in b &&
      sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  )
}

const blocks = (content: unknown): ContentBlock[] =>
  Array.isArray(content)
    ? content.filter((b): b is ContentBlock => typeof b === 'object' && b !== null)
    : typeof content === 'string'
      ? [{ type: 'text', text: content }]
      : []

/** A tool result's content as text: a string, or its text blocks joined. */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  return blocks(content)
    .map((b) => (b.type === 'text' ? (b.text ?? '') : b.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n')
}

/** A tool result's pictures, as `data:` addresses. */
function resultImages(content: unknown): string[] | undefined {
  const images = blocks(content).flatMap((block) => {
    const source = block.type === 'image' && isRecord(block.source) ? block.source : undefined
    const { media_type: type, data } = source ?? {}
    return typeof type === 'string' && /^image\/(png|jpeg|webp|gif)$/.test(type) && data
      ? [`data:${type};base64,${data}`]
      : []
  })
  return images.length > 0 ? images : undefined
}

/** Claude Code's markers for a turn the user stopped. */
const INTERRUPTED_NOTE = '[Request interrupted by user'
const REJECTED_TOOL = "The user doesn't want to proceed with this tool use."

const SIGN_IN_FAILURES: Record<SignInProblem, string> = {
  expired: 'Your Claude login has expired.',
  apiKey: 'Claude didn’t accept the Anthropic API key.',
  signedOut: 'Claude Code couldn’t sign in.',
}

/**
 * An API error from the harness, in our words where we know it. For a sign-in failure the
 * banner above the message box says what to do, and what Claude Code said is kept aside.
 */
export function apiError(code: string, said: string): { text: string; detail?: string } {
  const detail = said || code
  if (code === 'authentication_failed') {
    return { text: SIGN_IN_FAILURES[signInProblem(detail)], detail }
  }
  if (code === 'billing_error') {
    return {
      text: `Claude couldn’t run because of a billing problem (${detail}). Check your plan or API credit.`,
    }
  }
  return { text: `Claude ran into an error (${detail}).` }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function failureText(payload: Payload): string {
  const errors = Array.isArray(payload.errors)
    ? payload.errors.filter((e) => typeof e === 'string')
    : []
  if (errors.length) return errors.join('\n')
  if (typeof payload.result === 'string' && payload.result) return payload.result
  return 'The turn failed.'
}

/** The version a successful PublishArtifact call made, from its answer. */
export function publishedArtifact(
  call: ToolCall,
): { artifactId: string; version: number; title: string } | undefined {
  if (call.name !== PUBLISH_ARTIFACT || !call.result || call.result.isError) return undefined
  try {
    const { artifactId, version, title } = JSON.parse(call.result.text) as Record<string, unknown>
    return typeof artifactId === 'string' && typeof version === 'number'
      ? { artifactId, version, title: typeof title === 'string' ? title : 'artifact' }
      : undefined
  } catch {
    return undefined
  }
}

const PUBLISH_ARTIFACT = `mcp__${SESSION_TOOLS_SERVER}__PublishArtifact`

const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** Claude Code's note ahead of a sub-agent's report. */
const TOOLS_USED_NOTE = /^<tools-used-before-summary>[\s\S]*?<\/tools-used-before-summary>\s*/

/** What a sub-agent's call result says of its run. */
function agentResult(call: ToolCall, run: AgentRun): void {
  const result = call.result
  if (!result) return
  const structured = isRecord(result.structured) ? result.structured : {}
  if (typeof structured.resolvedModel === 'string') run.model = structured.resolvedModel
  // Launched into the background: this result only says so, and the report comes later.
  if (structured.status === 'async_launched') {
    run.background = true
    return
  }
  run.status = result.stopped ? 'stopped' : result.isError ? 'failed' : 'completed'
  run.toolUses = number(structured.totalToolUseCount) ?? run.toolUses
  run.durationMs = number(structured.totalDurationMs) ?? run.durationMs
  if (run.status !== 'completed') return
  const text = Array.isArray(structured.content) ? resultText(structured.content) : result.text
  run.report = text.replace(TOOLS_USED_NOTE, '').trim() || undefined
}

/** A background sub-agent's end, which comes as a message of its own. */
function agentEnded(run: AgentRun, payload: Payload): void {
  if (payload.status !== 'completed' && payload.status !== 'failed' && payload.status !== 'stopped')
    return
  run.status = payload.status
  const usage = isRecord(payload.usage) ? payload.usage : {}
  run.toolUses = number(usage.tool_uses) ?? run.toolUses
  run.durationMs = number(usage.duration_ms) ?? run.durationMs
  if (run.background && payload.summary) run.report = payload.summary
}

/**
 * The transcript's items from a session's events, in order. Tool results attach to their call
 * rather than showing on their own, and a sub-agent's messages (`parent_tool_use_id`) to the
 * call that started it. Reverted events are skipped.
 */
/** Claude Code's plan files, written in plan mode. */
const PLAN_FILE = /\/\.claude\/plans\/[^/]+\.md$/

/**
 * Follows what Claude Code writes to its plan file: ExitPlanMode is often called without the
 * plan's text, which is then only in that file.
 */
function planFileAfter(plan: string, call: ToolCall): string {
  const { file_path, content, old_string, new_string, replace_all } = call.input
  if (typeof file_path !== 'string' || !PLAN_FILE.test(file_path)) return plan
  if (call.name === 'Write' && typeof content === 'string') return content
  if (call.name === 'Edit' && typeof old_string === 'string' && typeof new_string === 'string') {
    return replace_all === true
      ? plan.split(old_string).join(new_string)
      : plan.replace(old_string, () => new_string)
  }
  return plan
}

/** Notes the subjects of the tasks a call created or reported. */
function rememberTasks(tasks: Map<string, string>, call: ToolCall): void {
  if (!call.name.startsWith('Task') || !isRecord(call.result?.structured)) return
  const { task, tasks: list } = call.result.structured
  for (const each of Array.isArray(list) ? list : [task]) {
    if (isRecord(each) && typeof each.id === 'string' && typeof each.subject === 'string') {
      tasks.set(each.id, each.subject)
    }
  }
  const subject = call.input.subject
  if (call.name === 'TaskUpdate' && typeof subject === 'string') {
    tasks.set(String(call.input.taskId), subject)
  }
}

export function buildTranscript(events: readonly StoredSessionEvent[]): TranscriptItem[] {
  const items: TranscriptItem[] = []
  const usage = sessionUsage(events).turns
  const calls = new Map<string, ToolCall>()
  /** Task ids to their subjects, from the calls that named them. */
  const tasks = new Map<string, string>()
  /** The current turn was stopped: its failed result isn't an error worth showing. */
  let stopped = false
  /** The current turn's failure was already explained (an API error): skip its failed result. */
  let explained = false
  /** The plan file's contents, as written so far. */
  let planFile = ''
  /** Each turn's end line, which its changed files go above. */
  const turnEnds = new Map<string, TranscriptItem>()
  const turnChanges = new Map<string, Extract<TranscriptItem, { kind: 'changes' }>>()
  /** The turns that only cleared the conversation: they have nothing to show of their own. */
  const clearing = new Set<string>()
  for (const event of events) {
    if (event.revertedAt !== null) continue
    const index = event.sessionIndex
    if (event.type === 'userMessage') {
      // Queued messages wait in the list above the composer; one shows here once it's sent.
      if (event.state !== 'sent') continue
      if (event.steered) {
        items.push({
          kind: 'user',
          key: `u${index}`,
          index,
          messageId: event.id,
          text: event.message,
          steered: true,
          ...(event.attachments && { attachments: event.attachments }),
          ...(event.senderExtension && { senderExtension: event.senderExtension }),
        })
        continue
      }
      stopped = false
      explained = false
      if (clearsConversation(event.message)) {
        if (event.turnId) clearing.add(event.turnId)
        items.push({ kind: 'cleared', key: `x${index}`, index })
        continue
      }
      items.push({
        kind: 'user',
        key: `u${index}`,
        index,
        messageId: event.id,
        text: event.message,
        ...(event.attachments && { attachments: event.attachments }),
        ...(event.senderExtension && { senderExtension: event.senderExtension }),
      })
      continue
    }
    if (event.type === 'checkpointCreated') {
      if (event.checkpointType !== 'end' || !event.diff?.length) continue
      // Saved after the turn's last message, so it moves up above that turn's end line.
      const end = turnEnds.get(event.turnId)
      const at = end ? items.indexOf(end) : items.length
      const changes: TranscriptItem = {
        kind: 'changes',
        key: `f${index}`,
        index,
        turnId: event.turnId,
        files: event.diff,
        undone: [],
      }
      items.splice(at, 0, changes)
      turnChanges.set(event.turnId, changes)
      continue
    }
    const revert = fileRevert(event)
    if (revert) {
      turnChanges.get(revert.reverted_turn_id)?.undone.push(revert.path)
      items.push({ kind: 'fileReverted', key: `v${index}`, index, path: revert.path })
      continue
    }
    if (event.type !== 'agent' || !isRecord(event.rawPayload)) continue
    const payload = event.rawPayload as Payload
    const parent = payload.parent_tool_use_id
    // A sub-agent's messages go in its card; one whose call isn't here is left out.
    const run = parent ? calls.get(parent)?.agent : undefined
    if (parent && !run) continue
    const into = run?.items ?? items

    if (isAgentTurnStart(payload)) {
      // A turn of its own, as a message would start. Answering a late steer, it follows on
      // from the message steered in, which is already in sight.
      stopped = false
      explained = false
      if (agentTurnReason(payload) === 'background') {
        items.push({ kind: 'resumed', key: `b${index}`, index })
      }
      continue
    }
    if (payload.type === 'assistant') {
      // A failed API call (no login, bad key, billing…): one explained error instead of its text.
      if (typeof payload.error === 'string') {
        const said = blocks(payload.message?.content)
          .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
          .join('\n')
          .trim()
        into.push({
          kind: 'error',
          key: `e${index}`,
          index,
          ...apiError(payload.error, said),
        })
        if (!run) explained = true
        continue
      }
      blocks(payload.message?.content).forEach((block, n) => {
        const key = `a${index}.${n}`
        if (block.type === 'text' && block.text?.trim()) {
          into.push({ kind: 'text', key, index, text: block.text })
        } else if (block.type === 'thinking' && block.thinking?.trim()) {
          into.push({ kind: 'thinking', key, index, text: block.thinking })
        } else if (block.type === 'tool_use' && block.id && block.name) {
          const call: ToolCall = {
            id: block.id,
            name: block.name,
            input: isRecord(block.input) ? block.input : {},
          }
          planFile = planFileAfter(planFile, call)
          if (call.name === 'ExitPlanMode' && !call.input.plan && planFile) {
            call.input = { ...call.input, plan: planFile }
          }
          if (isAgentTool(call.name)) {
            call.agent = {
              items: [],
              status: 'working',
              ...(call.input.run_in_background === true && { background: true }),
              ...(typeof call.input.model === 'string' && { model: call.input.model }),
            }
          }
          if (call.name === 'TaskGet' || call.name === 'TaskUpdate') {
            const subject = tasks.get(String(call.input.taskId))
            if (subject) call.taskSubject = subject
          }
          calls.set(block.id, call)
          into.push({ kind: 'tool', key: block.id, index, call })
        }
      })
    } else if (payload.type === 'user') {
      const results = blocks(payload.message?.content).filter((b) => b.type === 'tool_result')
      for (const block of results) {
        const call = block.tool_use_id ? calls.get(block.tool_use_id) : undefined
        if (!call) continue
        const text = resultText(block.content)
        const rejected = text.startsWith(REJECTED_TOOL)
        call.result = {
          text,
          isError: block.is_error === true && !rejected,
          stopped: rejected || undefined,
          // Claude Code sends one structured result per message, for its single tool result.
          structured: results.length === 1 ? payload.tool_use_result : undefined,
          images: resultImages(block.content),
        }
        if (call.agent) agentResult(call, call.agent)
        rememberTasks(tasks, call)
      }
      const note = blocks(payload.message?.content).some(
        (b) => b.type === 'text' && b.text?.startsWith(INTERRUPTED_NOTE),
      )
      if (note && !stopped && !run) {
        stopped = true
        items.push({ kind: 'stopped', key: `s${index}`, index })
      }
    } else if (payload.type === 'system' && payload.subtype === 'task_notification') {
      const agent = payload.tool_use_id ? calls.get(payload.tool_use_id)?.agent : undefined
      if (agent) agentEnded(agent, payload)
    } else if (run) {
      // Nothing else of a sub-agent's shows: its result ends its task, not the turn.
    } else if (payload.type === 'result') {
      // A turn can't end while it waits on a sub-agent: one with no result was cut off.
      for (const { agent, result } of calls.values()) {
        if (agent?.status === 'working' && !agent.background && !result) agent.status = 'stopped'
      }
      if (payload.is_error && !stopped && !explained)
        items.push({ kind: 'error', key: `e${index}`, index, text: failureText(payload) })
      if (event.turnId && clearing.has(event.turnId)) continue
      const end: TranscriptItem = {
        kind: 'turnEnd',
        key: `r${index}`,
        index,
        ...(event.turnId && { turnId: event.turnId }),
        durationMs: typeof payload.duration_ms === 'number' ? payload.duration_ms : undefined,
        ...(usage.has(index) && { usage: usage.get(index) }),
        endedAt: event.receivedAt,
      }
      items.push(end)
      if (event.turnId) turnEnds.set(event.turnId, end)
    } else if (payload.type === 'system' && payload.subtype === 'compact_boundary') {
      items.push({ kind: 'compact', key: `c${index}`, index })
    }
  }
  return items
}
