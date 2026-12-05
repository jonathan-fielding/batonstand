import { type FileAttachment, messageParts, type StoredSessionEvent } from '@batonstand/protocol'
import { AppWindow, Brain, ChevronDown, ChevronRight, GitFork, History } from 'lucide-react'
import { Component, memo, type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { ChangedFiles } from './ChangedFiles.tsx'
import { useCardOpen } from './expanded.ts'
import { Markdown } from './Markdown.tsx'
import {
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
      <span className="min-w-0 truncate text-sm">{view.label}</span>
      {(!open || keepStatus) && status}
      {view.detail && (!open || view.detailAlways) && (
        <span className="ml-auto max-w-[400px] min-w-0 truncate text-right font-mono text-xs text-fg-muted">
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

function ErrorBlock({ text }: { text: string }) {
  const cut = text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}…` : text
  return (
    <div
      role="alert"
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
            <div className={BODY}>
              <Fallback fallback={fallback}>{view.body?.()}</Fallback>
            </div>
          ))}
      </Card>
      {failed && !view.ownsError && <ErrorBlock text={call.result?.text || 'The tool failed.'} />}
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
      {() => <Markdown text={text} className="mt-1 pl-7 text-fg-muted" />}
    </Card>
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

function Item({
  item,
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
}: RowProps) {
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
          <div data-testid="assistant-message" className="select-text">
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
      return <ToolCard call={item.call} onOpenArtifact={onOpenArtifact} />
    case 'error':
      return <ErrorBlock text={item.text} />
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

type RowProps = {
  item: TranscriptItem
  formatTime: (ms: number) => string
  /** On a `/clear` with messages before it: whether they show, and the way to change that. */
  earlierShown?: boolean
  onToggleEarlier?: (key: string) => void
} & TranscriptActions

/**
 * One item in its place. Drawn again only when it says something else: a long chat gains a
 * message without the rest being redrawn. Off screen, the browser neither lays it out nor
 * paints it, though it stays in the page for find and screen readers. (That clips at the edges,
 * so each row has room around it for focus rings.)
 */
const Row = memo(
  function Row(props: RowProps) {
    const { item } = props
    return (
      <li
        data-key={item.key}
        data-index={item.index}
        data-kind={item.kind}
        className="-mx-1 p-1 [contain-intrinsic-size:auto_3rem] [content-visibility:auto]"
      >
        <Item {...props} />
      </li>
    )
  },
  ({ item: before, ...was }, { item: now, ...is }) =>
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
  const items = useMemo(() => buildTranscript(events), [events])
  const stable = useStableActions(actions)
  /** The last `/clear`: what's before it is put away until asked for. */
  const cleared = items.findLastIndex((item) => item.kind === 'cleared')
  const [earlier, setEarlier] = useState<string>()
  const showEarlier = cleared !== -1 && earlier === items[cleared]?.key
  const toggleEarlier = useCallback(
    (key: string) => setEarlier((shown) => (shown === key ? undefined : key)),
    [],
  )
  return (
    <ol aria-label="Messages" className="flex flex-col gap-1">
      {items.slice(showEarlier ? 0 : Math.max(cleared, 0)).map((item) => (
        <Row
          key={item.key}
          item={item}
          formatTime={formatTime}
          {...stable}
          // Offered at the last `/clear`, when something came before it.
          {...(item === items[cleared] &&
            cleared > 0 && { earlierShown: showEarlier, onToggleEarlier: toggleEarlier })}
        />
      ))}
    </ol>
  )
}
