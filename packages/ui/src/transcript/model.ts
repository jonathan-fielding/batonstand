import {
  type CheckpointFileChange,
  clearsConversation,
  fileRevert,
  type MessageAttachment,
  SESSION_TOOLS_SERVER,
  type StoredSessionEvent,
  sessionUsage,
  type TurnUsage,
} from '@batonstand/protocol'

/** A tool call with its result once it arrives (each tool_use pairs with its tool_result). */
export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
  result?: ToolResult
}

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
  | { kind: 'error'; key: string; index: number; text: string }
  | { kind: 'compact'; key: string; index: number }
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

/** How to fix Claude Code's sign-in failures. */
export const SIGN_IN_HELP =
  'To fix it, run `claude` in Terminal and sign in with /login, or add an Anthropic API key in Settings.'

/** An API error from the harness, with what to do about it where we know. */
export function apiErrorText(code: string, said: string): string {
  const detail = said || code
  if (code === 'authentication_failed') {
    // An API key was used and refused: from Settings, or the user's own environment.
    if (/api key/i.test(detail)) {
      return `Claude Code couldn’t sign in (${detail}). Check or remove the Anthropic API key in Settings (or the ANTHROPIC_API_KEY your shell sets), or run \`claude\` in Terminal and sign in with /login.`
    }
    return `Claude Code couldn’t sign in (${detail}). ${SIGN_IN_HELP}`
  }
  if (code === 'billing_error') {
    return `Claude couldn’t run because of a billing problem (${detail}). Check your plan or API credit.`
  }
  return `Claude ran into an error (${detail}).`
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

/**
 * The transcript's items from a session's events, in order. Tool results attach to their call
 * rather than showing on their own. Sub-agent messages (`parent_tool_use_id`) are left out until
 * agent cards exist; reverted events are skipped.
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

export function buildTranscript(events: readonly StoredSessionEvent[]): TranscriptItem[] {
  const items: TranscriptItem[] = []
  const usage = sessionUsage(events).turns
  const calls = new Map<string, ToolCall>()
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
    if (payload.parent_tool_use_id) continue

    if (payload.type === 'assistant') {
      // A failed API call (no login, bad key, billing…): one explained error instead of its text.
      if (typeof payload.error === 'string') {
        const said = blocks(payload.message?.content)
          .map((b) => (b.type === 'text' ? (b.text ?? '') : ''))
          .join('\n')
          .trim()
        items.push({
          kind: 'error',
          key: `e${index}`,
          index,
          text: apiErrorText(payload.error, said),
        })
        explained = true
        continue
      }
      blocks(payload.message?.content).forEach((block, n) => {
        const key = `a${index}.${n}`
        if (block.type === 'text' && block.text?.trim()) {
          items.push({ kind: 'text', key, index, text: block.text })
        } else if (block.type === 'thinking' && block.thinking?.trim()) {
          items.push({ kind: 'thinking', key, index, text: block.thinking })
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
          calls.set(block.id, call)
          items.push({ kind: 'tool', key: block.id, index, call })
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
      }
      const note = blocks(payload.message?.content).some(
        (b) => b.type === 'text' && b.text?.startsWith(INTERRUPTED_NOTE),
      )
      if (note && !stopped) {
        stopped = true
        items.push({ kind: 'stopped', key: `s${index}`, index })
      }
    } else if (payload.type === 'result') {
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
