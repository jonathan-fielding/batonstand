import { type FileAttachment, messageParts, type StoredSessionEvent } from '@batonstand/protocol'
import {
  AppWindow,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GitFork,
  History,
  LoaderCircle,
} from 'lucide-react'
import { Component, memo, type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { AgentBody } from './AgentBody.tsx'
import { ChangedFiles } from './ChangedFiles.tsx'
import { useCardOpen, useExpanded } from './expanded.ts'
import {
  agentNodes,
  lastCleared,
  layoutTranscript,
  summarize,
  summaryLabel,
  type TranscriptNode,
} from './grouping.ts'
import { Markdown } from './Markdown.tsx'
import {
  type AgentRun,
  buildTranscript,
  publishedArtifact,
  sameValue,
  type ToolCall,
  type TranscriptItem,
} from './model.ts'
import { generic, MAX_OUTPUT, type ToolView, toolView } from './tools.tsx'
import { Attachments, MessageText } from './UserMessage.tsx'
import { formatCost, formatTokens, sentTokens, usageDetail } from './usage-format.ts'

/** Renders its fallback when a card body throws (fall back to the generic card). */
class Fallback extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

const BODY = 'mt-2 rounded-md border border-border bg-fg/5 p-3 font-mono text-xs select-text'

/** The shared card chrome: `[icon] [label] [status] … [detail]`, and a body below when open. */
function Card({
  id,
  view,
  status,
  testId,
  defaultOpen,
  keepStatus,
  children,
}: {
  id: string
  view: Pick<ToolView, 'icon' | 'label' | 'detail' | 'detailAlways'>
  status?: ReactNode
  testId: string
  defaultOpen?: boolean
  /** The status stays in the header while the card is open (plan and question badges). */
  keepStatus?: boolean
  children?: () => ReactNode
}) {
  const [open, setOpen] = useCardOpen(id, defaultOpen)
  const expandable = children !== undefined
  const Icon = view.icon
  const header = (
    <>
      <span className="relative size-4 shrink-0 text-fg-muted">
        <Icon className={`size-4 ${expandable ? 'group-hover:invisible' : ''}`} aria-hidden />
        {expandable &&
          (open ? (
            <ChevronDown
              className="invisible absolute inset-0 size-4 group-hover:visible"
              aria-hidden
            />
          ) : (
            <ChevronRight
              className="invisible absolute inset-0 size-4 group-hover:visible"
              aria-hidden
            />
          ))}
      </span>
      <span data-find={`${id}:head`} className="min-w-0 truncate text-sm">
        {view.label}
      </span>
      {(!open || keepStatus) && status}
      {view.detail && (!open || view.detailAlways) && (
        <span
          data-find={`${id}:head`}
          className="ml-auto max-w-[400px] min-w-0 truncate text-right font-mono text-xs text-fg-muted"
        >
          {view.detail}
        </span>
      )}
    </>
  )
  return (
    <div data-testid={testId} data-open={expandable ? String(open) : undefined}>
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="group flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-fg/5"
        >
          {header}
        </button>
      ) : (
        <div className="flex items-center gap-2 px-1 py-0.5">{header}</div>
      )}
      {expandable && open && children()}
    </div>
  )
}

function ErrorBlock({ id, text, detail }: { id: string; text: string; detail?: string }) {
  const cut = text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}…` : text
  // A failure we have our own words for: those, with the harness's folded away.
  if (detail) {
    return (
      <div
        role="alert"
        className="mt-1 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger select-text"
      >
        <p data-find={id}>{cut}</p>
        <details className="mt-1 text-xs text-fg-muted">
          <summary className="cursor-pointer">What Claude Code said</summary>
          <p className="mt-1 font-mono whitespace-pre-wrap break-words">
            {detail.slice(0, MAX_OUTPUT)}
          </p>
        </details>
      </div>
    )
  }
  return (
    <div
      role="alert"
      data-find={id}
      className="mt-1 rounded-md bg-danger/10 p-2 font-mono text-xs whitespace-pre-wrap break-all text-danger select-text"
    >
      {cut}
    </div>
  )
}

function ToolCard({
  call,
  onOpenArtifact,
}: {
  call: ToolCall
  onOpenArtifact?: TranscriptActions['onOpenArtifact']
}) {
  const published = publishedArtifact(call)
  const view = toolView(call)
  const failed = call.result?.isError === true
  const fallback = generic(call).body?.()
  return (
    <div data-tool={call.name}>
      <Card
        id={call.id}
        view={view}
        testId="tool-card"
        defaultOpen={view.defaultOpen}
        keepStatus={view.status !== undefined}
        status={
          view.status ??
          (failed ? (
            <span className="text-xs text-danger">Failed</span>
          ) : call.result?.stopped ? (
            <span className="text-xs text-fg-muted">Stopped</span>
          ) : undefined)
        }
      >
        {view.body &&
          (() => (
            <div data-find={`${call.id}:body`} className={BODY}>
              <Fallback fallback={fallback}>{view.body?.()}</Fallback>
            </div>
          ))}
      </Card>
      {failed && !view.ownsError && (
        <ErrorBlock id={`${call.id}:error`} text={call.result?.text || 'The tool failed.'} />
      )}
      {published && onOpenArtifact && (
        <button
          type="button"
          onClick={() => onOpenArtifact(published.artifactId, published.version)}
          className="mt-1 ml-7 flex max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-0.5 text-xs hover:bg-fg/5"
        >
          <AppWindow className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
          <span className="truncate">
            Open {published.title} (v{published.version})
          </span>
        </button>
      )}
    </div>
  )
}

function ThinkingRow({ id, text }: { id: string; text: string }) {
  const preview = text.trim().split('\n')[0] ?? ''
  return (
    <Card
      id={id}
      testId="thinking"
      view={{
        icon: Brain,
        label: 'Thinking',
        detail: <span className="font-sans">{preview}</span>,
      }}
    >
      {() => (
        <div data-find={`${id}:body`}>
          <Markdown text={text} className="mt-1 pl-7 text-fg-muted" />
        </div>
      )}
    </Card>
  )
}

const AGENT_STATUS = {
  working: { icon: LoaderCircle, label: 'Working', colour: 'animate-spin text-accent' },
  completed: { icon: CircleCheck, label: 'Done', colour: 'text-success' },
  failed: { icon: CircleAlert, label: 'Failed', colour: 'text-danger' },
  stopped: { icon: CircleAlert, label: 'Stopped', colour: 'text-fg-muted' },
}

/** How a sub-agent is getting on: an icon, and how much it did once it's done. */
function AgentStatus({ run }: { run: AgentRun }) {
  const { icon: Icon, label, colour } = AGENT_STATUS[run.status]
  const calls = run.toolUses ?? run.items.filter((item) => item.kind === 'tool').length
  const done = [
    calls > 0 && `${calls} tool call${calls === 1 ? '' : 's'}`,
    run.durationMs !== undefined && formatDuration(run.durationMs),
  ].filter(Boolean)
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-fg-muted">
      <Icon aria-label={label} role="img" className={`size-3.5 ${colour}`} />
      {done.join(' · ')}
    </span>
  )
}

/** The last thing a working sub-agent did, in a line. */
function latestStep(run: AgentRun): string | undefined {
  const last = run.items.at(-1)
  if (last?.kind === 'tool') {
    const view = toolView(last.call)
    return [view.label, view.detailText].filter(Boolean).join(' · ')
  }
  if (last?.kind === 'text') return last.text.trim().split('\n')[0]
  return undefined
}

function AgentCard({ call, run, ...props }: { call: ToolCall; run: AgentRun } & ItemProps) {
  const view = toolView(call)
  const [open] = useCardOpen(call.id)
  const step = run.status === 'working' && !open ? latestStep(run) : undefined
  const prompt = typeof call.input.prompt === 'string' ? call.input.prompt : ''
  return (
    <div data-tool={call.name} data-agent={run.status}>
      <Card
        id={call.id}
        view={view}
        testId="agent-card"
        keepStatus
        status={<AgentStatus run={run} />}
      >
        {() => (
          <AgentBody id={call.id} prompt={prompt} run={run}>
            <Nodes {...props} nodes={agentNodes(run)} />
          </AgentBody>
        )}
      </Card>
      {step && (
        <p data-testid="agent-step" className="truncate pl-7 text-xs text-fg-muted">
          {step}
        </p>
      )}
      {run.status === 'failed' && (
        <ErrorBlock id={`${call.id}:error`} text={call.result?.text || 'The sub-agent failed.'} />
      )}
    </div>
  )
}

/** The icons of what's folded away: thinking first, then each tool once. */
function FoldIcons({ thought, tools }: { thought: boolean; tools: readonly string[] }) {
  const icons = new Set([
    ...(thought ? [Brain] : []),
    ...tools.map((name) => toolView({ id: '', name, input: {} }).icon),
  ])
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1 text-fg-muted">
      {[...icons].slice(0, 6).map((Icon, n) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: icons have no identity but their place
        <Icon key={n} className="size-3.5" />
      ))}
    </span>
  )
}

/** One line standing for several items, which opens to show them. */
function Fold({
  node,
  ...props
}: { node: Extract<TranscriptNode, { kind: 'group' | 'summary' }> } & ItemProps) {
  // A turn that ends folds what was being read: stay open if any of it was opened.
  const [wasOpened] = useState(() => {
    if (node.kind !== 'summary') return false
    const { overrides } = useExpanded.getState()
    return node.items.some(
      (item) => overrides[item.kind === 'tool' ? item.call.id : item.key] === true,
    )
  })
  const [open, setOpen] = useCardOpen(node.key, wasOpened)
  const summary = summarize(node.items)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div
      data-testid={node.kind === 'group' ? 'tool-group' : 'turn-summary'}
      data-open={String(open)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-sm text-fg-muted hover:bg-fg/5 hover:text-fg"
      >
        <Chevron className="size-4 shrink-0" aria-hidden />
        {summary.server && node.kind === 'group' ? (
          <span className="flex min-w-0 items-center gap-2 overflow-hidden">
            <span className="truncate">{summary.server.name}</span>
            {summary.server.calls.map(([tool, count]) => (
              <span
                key={tool}
                className="shrink-0 rounded border border-border px-1.5 font-mono text-xs"
              >
                {tool} ×{count}
              </span>
            ))}
          </span>
        ) : (
          <>
            <span className="min-w-0 truncate">{summaryLabel(summary)}</span>
            <FoldIcons thought={summary.thought} tools={summary.tools} />
          </>
        )}
        {!open && summary.failed > 0 && (
          <span className="shrink-0 text-xs text-danger">
            {summary.failed} tool call{summary.failed === 1 ? '' : 's'} failed
          </span>
        )}
      </button>
      {open && (
        <div className="ml-3 border-l border-border pl-2">
          <Nodes
            {...props}
            nodes={
              node.kind === 'summary'
                ? node.nodes
                : node.items.map((item) => ({ kind: 'item' as const, key: item.key, item }))
            }
          />
        </div>
      )}
    </div>
  )
}

function Node({ node, ...props }: { node: TranscriptNode } & ItemProps) {
  return node.kind === 'item' ? (
    <Item {...props} item={node.item} />
  ) : (
    <Fold {...props} node={node} />
  )
}

/** A list item the browser neither lays out nor paints while it's off screen. */
const SKIPPED = '-mx-1 p-1 [contain-intrinsic-size:auto_3rem] [content-visibility:auto]'

/** A list of items and folds inside another: a fold's, or a sub-agent's transcript. */
function Nodes({ nodes, ...props }: { nodes: readonly TranscriptNode[] } & ItemProps) {
  return (
    <ol className="flex flex-col py-1">
      {nodes.map((node) => (
        // Skipped while off screen, as rows are: an opened turn can be most of a chat.
        <li key={node.key} className={SKIPPED}>
          <Node {...props} node={node} />
        </li>
      ))}
    </ol>
  )
}

/** "4.9s", "2m 05s", "1h 02m". */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(Math.round(seconds % 60)).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

const defaultTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

/** What the user can do from the transcript; each is left out where it isn't possible. */
export interface TranscriptActions {
  /** Rewind to just before a message that started a turn. */
  onRewind?: (messageId: string) => void
  /** Undo a turn's changes to one file. */
  onUndoFile?: (turnId: string, path: string) => void
  /** Start a new chat from this one, up to a turn's end. */
  onFork?: (turnId: string) => void
  /** The shortcut that forks the whole chat, for the button's tooltip. */
  forkShortcut?: string
  /** Show what a turn changed, starting at one of its files. */
  onShowTurn?: (turnId: string, path: string) => void
  /** Shows an artifact a message embeds, in its place. */
  renderArtifact?: (artifactId: string, version: number) => ReactNode
  /** Opens the artifact a tool call published. */
  onOpenArtifact?: (artifactId: string, version: number) => void
  /** Shows a sent picture, under the message's attachments. */
  renderImage?: (file: FileAttachment) => ReactNode
}

/** What every item needs, however deep in folds and sub-agents it is. */
type ItemProps = {
  formatTime: (ms: number) => string
  /** On a `/clear` with messages before it: whether they show, and the way to change that. */
  earlierShown?: boolean
  onToggleEarlier?: (key: string) => void
} & TranscriptActions

function Item({ item, ...props }: { item: TranscriptItem } & ItemProps) {
  const {
    formatTime,
    onRewind,
    onUndoFile,
    onShowTurn,
    onFork,
    forkShortcut,
    renderImage,
    renderArtifact,
    onOpenArtifact,
    earlierShown,
    onToggleEarlier,
  } = props
  switch (item.kind) {
    case 'user':
      return (
        <div className="group relative">
          {/* A heading to a screen reader, to step from one message of yours to the next. */}
          <h2 className="sr-only">You said</h2>
          {onRewind && !item.steered && (
            <button
              type="button"
              aria-label="Rewind to this message"
              title="Rewind to this message"
              onClick={() => onRewind(item.messageId)}
              className="absolute top-1.5 right-1.5 rounded border border-border bg-bg p-1 text-fg-muted opacity-0 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
            >
              <History className="size-3.5" aria-hidden />
            </button>
          )}
          <div
            data-testid="user-message"
            data-find={item.key}
            data-steered={item.steered ? 'true' : undefined}
            className="rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm whitespace-pre-wrap select-text"
          >
            <MessageText text={item.text} />
          </div>
          {item.attachments && (
            <Attachments attachments={item.attachments} renderImage={renderImage} />
          )}
          {item.senderExtension && (
            <p data-testid="message-sender" className="mt-1 text-xs text-fg-muted">
              Sent by the {item.senderExtension} extension
              {item.steered && ' while Claude was working'}
            </p>
          )}
          {item.steered && !item.senderExtension && (
            <p className="mt-1 text-xs text-fg-muted">Sent while Claude was working</p>
          )}
        </div>
      )
    case 'text':
      return (
        <>
          <span className="sr-only">Claude:</span>
          <div data-testid="assistant-message" data-find={item.key} className="select-text">
            {renderArtifact ? (
              messageParts(item.text).map((part, n) =>
                part.kind === 'text' ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: parts have no identity but their place
                  <Markdown key={n} text={part.text} />
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above
                  <div key={n}>{renderArtifact(part.artifactId, part.version)}</div>
                ),
              )
            ) : (
              <Markdown text={item.text} />
            )}
          </div>
        </>
      )
    case 'thinking':
      return <ThinkingRow id={item.key} text={item.text} />
    case 'tool':
      return item.call.agent ? (
        <AgentCard {...props} call={item.call} run={item.call.agent} />
      ) : (
        <ToolCard call={item.call} onOpenArtifact={onOpenArtifact} />
      )
    case 'error':
      return <ErrorBlock id={item.key} text={item.text} detail={item.detail} />
    case 'stopped':
      return (
        <p data-testid="stopped" className="text-xs text-fg-muted">
          Stopped
        </p>
      )
    case 'compact':
      return (
        <div data-testid="compaction" className="flex items-center gap-2 text-xs text-fg-muted">
          <span className="h-px flex-1 bg-border" />
          Conversation compacted
          <span className="h-px flex-1 bg-border" />
        </div>
      )
    case 'resumed':
      return (
        <div data-testid="resumed" className="flex items-center gap-2 text-xs text-fg-muted">
          <span className="h-px flex-1 bg-border" />
          Background work finished · Claude carried on
          <span className="h-px flex-1 bg-border" />
        </div>
      )
    case 'cleared':
      return (
        <div data-testid="cleared" className="flex items-center gap-2 text-xs text-fg-muted">
          <span className="h-px flex-1 bg-border" />
          Chat cleared
          {onToggleEarlier && (
            <button
              type="button"
              aria-expanded={earlierShown}
              onClick={() => onToggleEarlier(item.key)}
              className="rounded border border-border px-1.5 hover:text-fg"
            >
              {earlierShown ? 'Hide earlier messages' : 'Show earlier messages'}
            </button>
          )}
          <span className="h-px flex-1 bg-border" />
        </div>
      )
    case 'changes':
      return (
        <ChangedFiles
          files={item.files}
          undone={item.undone}
          onUndo={onUndoFile && ((path) => onUndoFile(item.turnId, path))}
          onShow={
            onShowTurn &&
            item.files[0] &&
            (() => onShowTurn(item.turnId, item.files[0]?.path ?? ''))
          }
        />
      )
    case 'fileReverted':
      return (
        <p data-testid="file-reverted" className="text-xs text-fg-muted">
          Undid changes to <span className="font-mono">{item.path}</span>
        </p>
      )
    case 'turnEnd': {
      const meta = (
        <p data-testid="turn-meta" className="text-xs text-fg-muted">
          {item.durationMs !== undefined && `${formatDuration(item.durationMs)} · `}
          {item.usage && (
            <>
              <span data-testid="turn-usage" title={usageDetail(item.usage)}>
                {formatTokens(sentTokens(item.usage))} tokens in ·{' '}
                {formatTokens(item.usage.outputTokens)} out
                {item.usage.costUsd !== undefined && ` · ${formatCost(item.usage.costUsd)}`}
              </span>
              {' · '}
            </>
          )}
          <time dateTime={new Date(item.endedAt).toISOString()}>{formatTime(item.endedAt)}</time>
        </p>
      )
      const { turnId } = item
      if (!onFork || !turnId) return meta
      return (
        <div className="group flex items-center gap-2">
          {meta}
          <button
            type="button"
            title={`Start a new chat from here${forkShortcut ? ` (${forkShortcut} forks the whole chat)` : ''}`}
            onClick={() => onFork(turnId)}
            className="flex items-center gap-1 rounded border border-border px-1.5 text-xs text-fg-muted opacity-0 group-hover:opacity-100 hover:text-fg focus-visible:opacity-100"
          >
            <GitFork className="size-3" aria-hidden />
            Fork to new tab
          </button>
        </div>
      )
    }
  }
}

type RowProps = { node: TranscriptNode } & ItemProps

/**
 * One item or fold in its place. Drawn again only when it says something else: a long chat
 * gains a message without the rest being redrawn. Off screen, the browser neither lays it out
 * nor paints it, though it stays in the page for find and screen readers. (That clips at the
 * edges, so each row has room around it for focus rings.)
 */
const Row = memo(
  function Row(props: RowProps) {
    const { node } = props
    const item = node.kind === 'item' ? node.item : node.items[0]
    return (
      <li
        data-key={node.key}
        data-index={item?.index}
        data-kind={node.kind === 'item' ? node.item.kind : node.kind}
        className={SKIPPED}
      >
        <Node {...props} />
      </li>
    )
  },
  ({ node: before, ...was }, { node: now, ...is }) =>
    sameValue(before, now) &&
    Object.keys({ ...was, ...is }).every(
      (key) => was[key as keyof typeof was] === is[key as keyof typeof is],
    ),
)

/**
 * The actions as functions that stay the same from one render to the next, each calling the
 * latest one given. They change only as one comes or goes, which changes what rows offer.
 */
function useStableActions(actions: TranscriptActions): TranscriptActions {
  const latest = useRef(actions)
  latest.current = actions
  const { forkShortcut } = actions
  const offered = Object.entries(actions)
    .flatMap(([name, value]) => (typeof value === 'function' ? [name] : []))
    .sort()
    .join()
  return useMemo(() => {
    const stable = Object.fromEntries(
      offered
        .split(',')
        .filter(Boolean)
        .map((name) => [
          name,
          (...args: unknown[]) =>
            (latest.current[name as keyof TranscriptActions] as (...a: unknown[]) => unknown)(
              ...args,
            ),
        ]),
    ) as TranscriptActions
    return { ...stable, forkShortcut }
  }, [offered, forkShortcut])
}

export interface TranscriptProps extends TranscriptActions {
  events: readonly StoredSessionEvent[]
  /** How turn end times are shown (the gallery fixes the time zone). */
  formatTime?: (ms: number) => string
}

const localTime = (ms: number) => defaultTime.format(ms)

/** A session's transcript: messages, thinking, tool cards and errors, in order. */
export function Transcript({ events, formatTime = localTime, ...actions }: TranscriptProps) {
  const nodes = useMemo(() => layoutTranscript(buildTranscript(events)), [events])
  const stable = useStableActions(actions)
  /** The last `/clear`: what's before it is put away until asked for. */
  const cleared = lastCleared(nodes)
  const clearKey = nodes[cleared]?.key
  const [earlier, setEarlier] = useState<string>()
  /** Find in chat is on something from before it. */
  const found = useExpanded((state) => clearKey !== undefined && state.revealed.has(clearKey))
  const showEarlier = clearKey !== undefined && (earlier === clearKey || found)
  const toggleEarlier = useCallback(
    (key: string) => {
      setEarlier(showEarlier ? undefined : key)
      if (showEarlier) useExpanded.getState().setExpanded(key, false)
    },
    [showEarlier],
  )
  return (
    <ol aria-label="Messages" className="flex flex-col gap-1">
      {nodes.slice(showEarlier ? 0 : Math.max(cleared, 0)).map((node) => (
        <Row
          key={node.key}
          node={node}
          formatTime={formatTime}
          {...stable}
          // Offered at the last `/clear`, when something came before it.
          {...(node === nodes[cleared] &&
            cleared > 0 && { earlierShown: showEarlier, onToggleEarlier: toggleEarlier })}
        />
      ))}
    </ol>
  )
}
