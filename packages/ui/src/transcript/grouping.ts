import { messageParts, SESSION_TOOLS_SERVER } from '@batonstand/protocol'
import { type AgentRun, publishedArtifact, type ToolCall, type TranscriptItem } from './model.ts'

/**
 * How a transcript's items are folded to stay readable. A finished turn keeps what the user
 * said, what needs them and the closing answer; the work in between goes behind one summary
 * line. Within that, and while a turn runs, a run of tool calls becomes one group.
 */
export type TranscriptNode =
  | { kind: 'item'; key: string; item: TranscriptItem }
  /** A run of tool calls, with any thinking and short remarks between them. */
  | { kind: 'group'; key: string; items: TranscriptItem[] }
  /** The work of a finished turn, between the messages that stay in sight. */
  | { kind: 'summary'; key: string; items: TranscriptItem[]; nodes: TranscriptNode[] }

/** A turn's work is folded from this many items; fewer are shown as they are. */
const FOLD_FROM = 3
/** Tool calls it takes to make a group. */
const GROUP_FROM = 2
/** A remark this short, between tool calls, goes in their group. */
const SHORT_TEXT = 200

/** Calls the user has to see: a plan, a question, a page made for them. */
const needsUser = (call: ToolCall) =>
  call.name === 'ExitPlanMode' ||
  call.name === 'AskUserQuestion' ||
  publishedArtifact(call) !== undefined

const showsArtifact = (text: string) => messageParts(text).some((part) => part.kind !== 'text')

const working = (call: ToolCall) => call.agent?.status === 'working'

/** A sub-agent still at work stays in sight, as do the calls the user has to see. */
const groupable = (item: TranscriptItem) =>
  item.kind === 'thinking' ||
  (item.kind === 'tool' &&
    !needsUser(item.call) &&
    !working(item.call) &&
    item.call.name !== 'ImageGeneration')

const shortRemark = (item: TranscriptItem) =>
  item.kind === 'text' &&
  item.text.length <= SHORT_TEXT &&
  !item.text.includes('```') &&
  !showsArtifact(item.text)

const single = (item: TranscriptItem): TranscriptNode => ({ kind: 'item', key: item.key, item })

const toolCount = (items: readonly TranscriptItem[]) =>
  items.filter((item) => item.kind === 'tool').length

/**
 * Items with their runs of tool calls grouped. While they're still arriving (`live`), the
 * newest stays outside its group, so what's being done now is in sight.
 */
export function groupRuns(items: readonly TranscriptItem[], live = false): TranscriptNode[] {
  const nodes: TranscriptNode[] = []
  let at = 0
  while (at < items.length) {
    const first = items[at] as TranscriptItem
    if (!groupable(first)) {
      nodes.push(single(first))
      at++
      continue
    }
    // As far as the last call or thought reachable over short remarks.
    let end = at + 1
    for (let next = end; next < items.length; next++) {
      const item = items[next] as TranscriptItem
      if (groupable(item)) end = next + 1
      else if (!shortRemark(item)) break
    }
    let run = items.slice(at, end)
    const newest = live && end === items.length ? run.at(-1) : undefined
    if (newest) run = run.slice(0, -1)
    if (toolCount(run) >= GROUP_FROM) {
      nodes.push({ kind: 'group', key: `g:${first.key}`, items: run })
    } else {
      nodes.push(...run.map(single))
    }
    if (newest) nodes.push(single(newest))
    at = end
  }
  return nodes
}

/** The items of a finished turn that stay in sight. */
function staysVisible(turn: readonly TranscriptItem[]): Set<TranscriptItem> {
  const visible = new Set<TranscriptItem>()
  /** The last thing said, unless something that needs the user came after it. */
  let answer: TranscriptItem | undefined
  for (const item of turn) {
    if (item.kind === 'text') {
      answer = item
      if (showsArtifact(item.text)) visible.add(item)
    } else if (item.kind === 'thinking') {
    } else if (item.kind === 'tool') {
      if (needsUser(item.call)) {
        visible.add(item)
        if (!publishedArtifact(item.call)) answer = undefined
      } else if (working(item.call)) {
        visible.add(item)
      }
    } else {
      visible.add(item)
      if (item.kind === 'error') answer = undefined
    }
  }
  if (answer) visible.add(answer)
  return visible
}

function foldTurn(turn: readonly TranscriptItem[]): TranscriptNode[] {
  const visible = staysVisible(turn)
  const nodes: TranscriptNode[] = []
  let hidden: TranscriptItem[] = []
  const fold = () => {
    const first = hidden[0]
    if (first && hidden.length >= FOLD_FROM) {
      let inside = groupRuns(hidden)
      // One group that is all of it would only be a second thing to open.
      const [only] = inside
      if (inside.length === 1 && only?.kind === 'group') inside = only.items.map(single)
      nodes.push({ kind: 'summary', key: `t:${first.key}`, items: hidden, nodes: inside })
    } else {
      nodes.push(...hidden.map(single))
    }
    hidden = []
  }
  for (const item of turn) {
    if (visible.has(item)) {
      fold()
      nodes.push(single(item))
    } else {
      hidden.push(item)
    }
  }
  fold()
  return nodes
}

/** The whole transcript, turn by turn: finished ones folded, the one under way grouped. */
export function layoutTranscript(items: readonly TranscriptItem[]): TranscriptNode[] {
  const nodes: TranscriptNode[] = []
  let turn: TranscriptItem[] = []
  const close = (finished: boolean) => {
    if (turn.length) nodes.push(...(finished ? foldTurn(turn) : groupRuns(turn, true)))
    turn = []
  }
  for (const item of items) {
    // A new message starts a turn, as a `/clear` does, or Claude carrying on by itself,
    // whether or not the one before ended.
    if (
      (item.kind === 'user' && !item.steered) ||
      item.kind === 'cleared' ||
      item.kind === 'resumed'
    )
      close(true)
    turn.push(item)
    if (item.kind === 'turnEnd') close(true)
  }
  close(false)
  return nodes
}

/** A sub-agent's own transcript, grouped; it has no turns to fold. */
export const agentNodes = (run: AgentRun): TranscriptNode[] =>
  groupRuns(run.items, run.status === 'working')

/** Where the last `/clear` is, or -1: what's before it is put away until asked for. */
export const lastCleared = (nodes: readonly TranscriptNode[]) =>
  nodes.findLastIndex((node) => node.kind === 'item' && node.item.kind === 'cleared')

export interface FoldSummary {
  toolCalls: number
  messages: number
  subagents: number
  failed: number
  thought: boolean
  /** The tools used, each once, in the order first used. */
  tools: string[]
  /** When every call went to one MCP server other than the app's own: it, and calls per tool. */
  server?: { name: string; calls: [tool: string, count: number][] }
}

const MCP_TOOL = /^mcp__(.+?)__(.+)$/

/** What a group or a folded turn holds, for its one line. */
export function summarize(items: readonly TranscriptItem[]): FoldSummary {
  const calls = items.flatMap((item) => (item.kind === 'tool' ? [item.call] : []))
  const names = calls.map((call) => call.name)
  const matches = names.map((name) => MCP_TOOL.exec(name))
  const server = matches[0]?.[1]
  const oneServer =
    server !== undefined &&
    server !== SESSION_TOOLS_SERVER &&
    matches.every((match) => match?.[1] === server)
  const counts = new Map<string, number>()
  for (const match of oneServer ? matches : []) {
    const tool = match?.[2] ?? ''
    counts.set(tool, (counts.get(tool) ?? 0) + 1)
  }
  return {
    toolCalls: calls.filter((call) => !call.agent).length,
    messages: items.filter((item) => item.kind === 'text').length,
    subagents: calls.filter((call) => call.agent).length,
    failed: calls.filter((call) => call.result?.isError).length,
    thought: items.some((item) => item.kind === 'thinking'),
    tools: [...new Set(names)],
    ...(oneServer && { server: { name: server, calls: [...counts] } }),
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** "12 tool calls, 2 messages, 1 subagent". */
export function summaryLabel({ toolCalls, messages, subagents }: FoldSummary): string {
  const parts = [
    toolCalls > 0 && plural(toolCalls, 'tool call'),
    messages > 0 && plural(messages, 'message'),
    subagents > 0 && plural(subagents, 'subagent'),
  ].filter(Boolean)
  return parts.join(', ') || 'Thinking'
}
