import { randomUUID } from 'node:crypto'

/**
 * Copilot's ACP updates, as the Claude Agent SDK messages the transcript, usage and turn code
 * read (`assistant`, `user` with `tool_result`, `result`), so those need to know nothing of
 * which agent a chat has.
 */

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined

/** What the transcript says of a tool the user stopped. */
export const REJECTED_TOOL = "The user doesn't want to proceed with this tool use."
/** What it says of a turn the user stopped. */
export const INTERRUPTED = '[Request interrupted by user]'

export interface AcpUsage {
  inputTokens?: number
  outputTokens?: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
}

/** A tool call as the transcript and the approval card know it. */
export interface ToolInfo {
  id: string
  /** The Claude-style name: `Bash`, `Edit`, `mcp__server__tool`… */
  name: string
  input: Record<string, unknown>
  /** Files it would change, as Copilot said. */
  paths: string[]
  isEdit: boolean
  /** A tool of one of the servers given to the session, by its server's name. */
  server?: string
  /** Copilot's kind: `read`, `edit`, `execute`… */
  kind: string
}

interface Entry extends ToolInfo {
  /** The assistant message holding its `tool_use` is out. */
  emitted: boolean
  /** Edits wait for their diff: it's known with the permission request. */
  deferred: boolean
}

/** The old and new text of a unified diff's hunks, enough to show it as an edit. */
export function oldAndNew(diff: string): { oldText: string; newText: string } {
  const oldLines: string[] = []
  const newLines: string[] = []
  let inHunk = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith('-')) oldLines.push(line.slice(1))
    else if (line.startsWith('+')) newLines.push(line.slice(1))
    else if (line.startsWith(' ')) {
      oldLines.push(line.slice(1))
      newLines.push(line.slice(1))
    }
  }
  return { oldText: oldLines.join('\n'), newText: newLines.join('\n') }
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((block) => {
          if (!isRecord(block)) return ''
          if (block.type === 'content' && isRecord(block.content))
            return str(block.content.text) ?? ''
          return ''
        })
        .filter(Boolean)
        .join('\n')
    : ''

/** Copilot ends a shell result with `<shellId: 0 completed with exit code 0>`. */
const SHELL_TRAILER = /\n?<shellId: [^>]*>\s*$/

function describeTool(
  id: string,
  update: { title?: unknown; kind?: unknown; rawInput?: unknown; locations?: unknown },
  servers: readonly string[],
): Entry {
  const title = str(update.title) ?? 'tool'
  const kind = str(update.kind) ?? 'other'
  const raw = isRecord(update.rawInput) ? update.rawInput : {}
  const paths = [
    str(raw.fileName),
    str(raw.path),
    ...(Array.isArray(update.locations)
      ? update.locations.map((l) => (isRecord(l) ? str(l.path) : undefined))
      : []),
  ].filter((p): p is string => p !== undefined)
  const base = { id, kind, paths, emitted: false, deferred: false, isEdit: false }

  // A tool of a server we gave the session shows up as `<server>-<tool>`.
  const server = [...servers]
    .sort((a, b) => b.length - a.length)
    .find((name) => title.startsWith(`${name}-`))
  if (server) {
    return {
      ...base,
      server,
      name: `mcp__${server}__${title.slice(server.length + 1)}`,
      input: raw,
    }
  }
  switch (kind) {
    case 'execute':
      return {
        ...base,
        name: 'Bash',
        input: {
          command: str(raw.command) ?? title,
          ...(str(raw.description) && { description: str(raw.description) }),
        },
      }
    case 'read':
      if (str(raw.pattern)) {
        return { ...base, name: 'Glob', input: { pattern: raw.pattern, path: str(raw.paths) } }
      }
      return { ...base, name: 'Read', input: { file_path: str(raw.path) ?? paths[0] ?? title } }
    case 'edit':
      return {
        ...base,
        name: 'Edit',
        input: { file_path: paths[0] ?? '' },
        deferred: true,
        isEdit: true,
      }
    case 'delete':
    case 'move':
      return {
        ...base,
        name: kind === 'delete' ? 'Delete' : 'Move',
        input: { ...raw, path: paths[0] },
        isEdit: true,
      }
    case 'fetch':
      return { ...base, name: 'WebFetch', input: { url: str(raw.url) ?? title } }
    case 'search':
      return { ...base, name: 'WebSearch', input: { query: str(raw.query) ?? title } }
    default:
      if (str(raw.pattern) && /^search/i.test(title)) {
        return { ...base, name: 'Grep', input: { pattern: raw.pattern, path: str(raw.paths) } }
      }
      if (str(raw.pattern) && /^find/i.test(title)) {
        return { ...base, name: 'Glob', input: { pattern: raw.pattern, path: str(raw.paths) } }
      }
      return { ...base, name: title, input: isRecord(update.rawInput) ? raw : {} }
  }
}

export interface TranslatorOptions {
  /** Called with each message, ready to become an `agent` event. */
  emit(payload: unknown): void
  /** The names of the MCP servers the session has. */
  servers: readonly string[]
  sessionId: string
  /** The model the turn runs with, as the context's owner. */
  model(): string | undefined
}

/** One turn's worth of translation. */
export class Translator {
  private readonly options: TranslatorOptions
  private readonly entries = new Map<string, Entry>()
  /** Words not yet sent as a message: they go out when a tool starts or the turn ends. */
  private blocks: Json[] = []
  private context: { used: number; size: number } | undefined
  private lastText = ''

  constructor(options: TranslatorOptions) {
    this.options = options
  }

  /** Handles one `session/update`. */
  update(update: Json): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const content = isRecord(update.content) ? update.content : {}
        const text = str(content.text)
        if (text === undefined) return
        const type = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking'
        const key = type === 'text' ? 'text' : 'thinking'
        const last = this.blocks.at(-1)
        if (last?.type === type) last[key] = String(last[key]) + text
        else this.blocks.push({ type, [key]: text })
        return
      }
      case 'tool_call': {
        const id = str(update.toolCallId)
        if (!id) return
        this.flush()
        const entry = describeTool(id, update, this.options.servers)
        this.entries.set(id, entry)
        if (!entry.deferred) this.emitToolUse(entry)
        return
      }
      case 'tool_call_update': {
        const id = str(update.toolCallId)
        const entry = id ? this.entries.get(id) : undefined
        if (!entry) return
        const status = str(update.status)
        if (status !== 'completed' && status !== 'failed') return
        this.complete(entry, update, status === 'failed')
        return
      }
      case 'usage_update': {
        const used = update.used
        const size = update.size
        if (typeof used === 'number' && typeof size === 'number') this.context = { used, size }
        return
      }
      default:
    }
  }

  /**
   * The tool a permission request is about, with its `tool_use` out so the card is there when
   * the user is asked. An edit's diff comes with the request.
   */
  permission(toolCall: {
    toolCallId?: unknown
    title?: unknown
    kind?: unknown
    rawInput?: unknown
    locations?: unknown
  }): ToolInfo {
    const id = str(toolCall.toolCallId) ?? randomUUID()
    let entry = this.entries.get(id)
    if (!entry) {
      this.flush()
      entry = describeTool(id, toolCall, this.options.servers)
      this.entries.set(id, entry)
    }
    const raw = isRecord(toolCall.rawInput) ? toolCall.rawInput : {}
    if (entry.deferred && !entry.emitted) {
      const file = str(raw.fileName) ?? entry.paths[0]
      if (file && !entry.paths.includes(file)) entry.paths.unshift(file)
      const { oldText, newText } = str(raw.diff)
        ? oldAndNew(String(raw.diff))
        : { oldText: '', newText: '' }
      entry.input = { file_path: file ?? '', old_string: oldText, new_string: newText }
      this.emitToolUse(entry)
    } else if (!entry.emitted && !entry.deferred) {
      this.emitToolUse(entry)
    }
    return entry
  }

  /** Ends the turn: what's left of the words, then the result. */
  finish(end: {
    stopReason?: string
    usage?: AcpUsage
    /** Why it failed, when it did. */
    error?: string
    durationMs: number
  }): void {
    this.flush()
    // Edits that never got a card (no request, no diff) are shown as they were announced.
    for (const entry of this.entries.values()) if (!entry.emitted) this.emitToolUse(entry)
    const cancelled = end.stopReason === 'cancelled'
    if (cancelled) {
      this.options.emit({
        type: 'user',
        uuid: randomUUID(),
        session_id: this.options.sessionId,
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: INTERRUPTED }] },
      })
    }
    const failed =
      cancelled ||
      end.error !== undefined ||
      (end.stopReason !== undefined && end.stopReason !== 'end_turn')
    const reason =
      end.error ??
      (end.stopReason === 'max_tokens'
        ? 'The model stopped because it reached its output limit.'
        : end.stopReason === 'max_turn_requests'
          ? 'The agent stopped because it reached its limit of requests for a turn.'
          : end.stopReason === 'refusal'
            ? 'The model declined to continue.'
            : undefined)
    const usage = end.usage ?? {}
    const read = usage.cachedReadTokens ?? 0
    const written = usage.cachedWriteTokens ?? 0
    const model = this.options.model()
    this.options.emit({
      type: 'result',
      subtype: failed ? 'error_during_execution' : 'success',
      is_error: failed,
      ...(reason && { errors: [reason] }),
      result: this.lastText,
      duration_ms: end.durationMs,
      num_turns: 1,
      session_id: this.options.sessionId,
      uuid: randomUUID(),
      usage: {
        input_tokens: Math.max(0, (usage.inputTokens ?? 0) - read - written),
        output_tokens: usage.outputTokens ?? 0,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: written,
      },
      ...(model &&
        this.context && { modelUsage: { [model]: { contextWindow: this.context.size } } }),
    })
  }

  /** Tells the user something in the chat, apart from what the agent says. */
  note(text: string): void {
    this.flush()
    this.options.emit(this.assistant([{ type: 'text', text }], false))
  }

  /** Sends the words so far as one assistant message. */
  private flush(): void {
    const content = this.blocks.filter((block) => String(block.text ?? block.thinking ?? '').trim())
    this.blocks = []
    if (content.length === 0) return
    for (const block of content) if (block.type === 'text') this.lastText = String(block.text)
    this.options.emit(this.assistant(content, true))
  }

  private assistant(content: Json[], withUsage: boolean): Json {
    const model = this.options.model()
    return {
      type: 'assistant',
      uuid: randomUUID(),
      session_id: this.options.sessionId,
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        ...(model && { model }),
        content,
        ...(withUsage && this.context && { usage: { input_tokens: this.context.used } }),
      },
    }
  }

  private emitToolUse(entry: Entry): void {
    if (entry.emitted) return
    entry.emitted = true
    this.options.emit(
      this.assistant(
        [{ type: 'tool_use', id: entry.id, name: entry.name, input: entry.input }],
        false,
      ),
    )
  }

  private complete(entry: Entry, update: Json, failed: boolean): void {
    const raw = isRecord(update.rawOutput) ? update.rawOutput : {}
    const diff = Array.isArray(update.content)
      ? update.content.find((c) => isRecord(c) && c.type === 'diff')
      : undefined
    if (!entry.emitted) {
      // An edit nobody asked about: its diff is here.
      if (entry.deferred && isRecord(diff)) {
        const file = str(diff.path) ?? entry.paths[0] ?? ''
        const oldText = str(diff.oldText) ?? ''
        entry.input = oldText
          ? { file_path: file, old_string: oldText, new_string: String(diff.newText ?? '') }
          : { file_path: file, content: String(diff.newText ?? '') }
        if (!oldText) entry.name = 'Write'
      }
      this.emitToolUse(entry)
    }
    const contents = Array.isArray(raw.contents) ? raw.contents : []
    const exit = contents.find((c) => isRecord(c) && c.type === 'shell_exit')
    const exitCode = isRecord(exit) && typeof exit.exitCode === 'number' ? exit.exitCode : undefined
    const code = str(raw.code)
    const rejected = code === 'rejected' || code === 'denied'
    let text =
      str(raw.content) ??
      str(raw.message) ??
      (textOf(update.content) || (isRecord(diff) ? `Changed ${String(diff.path)}` : ''))
    text = text.replace(SHELL_TRAILER, '')
    if (rejected) text = `${REJECTED_TOOL}${str(raw.message) ? ` ${str(raw.message)}` : ''}`
    const isError = rejected ? true : failed || (exitCode !== undefined && exitCode !== 0)
    this.options.emit({
      type: 'user',
      uuid: randomUUID(),
      session_id: this.options.sessionId,
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: entry.id, content: text, is_error: isError }],
      },
      ...(entry.name === 'Bash' &&
        exitCode !== undefined && { tool_use_result: { stdout: text, stderr: '', exitCode } }),
    })
  }
}
