import {
  type CommandOutput,
  type ProtocolError,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import {
  highlightInBatches,
  languageForPath,
  Markdown,
  type Token,
  tokenStyle,
  useCodeTheme,
} from '@batonstand/ui/transcript'
import { useQuery } from '@tanstack/react-query'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { centreIn } from './scroll.ts'

/** Lines drawn together; off screen, the browser skips a whole block of them. */
const BLOCK = 100
/** One line's height in pixels, to size a block that isn't drawn. */
const LINE_PX = 20
/** Past this many lines, a file is shown plain: colouring it would take too many elements. */
const MAX_HIGHLIGHTED_LINES = 5000

const Lines = memo(function Lines({
  start,
  lines,
  tokens,
  marked,
  width,
}: {
  /** The first line's number, counted from 0. */
  start: number
  lines: readonly string[]
  tokens: readonly Token[][] | undefined
  /** The line to mark, if it's here. */
  marked: number | undefined
  width: number
}) {
  return (
    <div
      style={{
        contentVisibility: 'auto',
        containIntrinsicSize: `auto ${lines.length * LINE_PX}px`,
      }}
    >
      {lines.map((line, n) => {
        const number = start + n + 1
        return (
          <div
            key={number}
            data-line={number}
            aria-current={number === marked || undefined}
            className="flex min-h-5 aria-current:bg-accent/20"
          >
            <span
              className="mr-3 shrink-0 pl-3 text-right text-fg-muted/60 select-none"
              style={{ width: `calc(${width}ch + 0.75rem)` }}
            >
              {number}
            </span>
            <span className="whitespace-pre">
              {tokens?.[n]
                ? tokens[n].map((token, t) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity but their place
                    <span key={t} style={tokenStyle(token)}>
                      {token.content}
                    </span>
                  ))
                : line}
            </span>
          </div>
        )
      })}
    </div>
  )
})

/** A file's text, highlighted batch by batch. */
function FileText({
  path,
  text,
  line,
  request,
}: {
  path: string
  text: string
  line: number | undefined
  /** Goes up each time the file is opened, to scroll to the line again. */
  request: number
}) {
  const blocks = useMemo(() => {
    const lines = text.split('\n')
    // A trailing newline isn't an extra line.
    if (lines.length > 1 && lines.at(-1) === '') lines.pop()
    const blocks: string[][] = []
    for (let start = 0; start < lines.length; start += BLOCK) {
      blocks.push(lines.slice(start, start + BLOCK))
    }
    return blocks
  }, [text])
  const count = blocks.reduce((sum, block) => sum + block.length, 0)
  const [tokens, setTokens] = useState<Token[][][]>([])
  // Another file starts plain; another theme recolours what's there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared when the text changes
  useEffect(() => setTokens([]), [blocks, path])
  const theme = useCodeTheme()
  // biome-ignore lint/correctness/useExhaustiveDependencies: another theme, other colours
  useEffect(() => {
    const language = languageForPath(path)
    if (!language || count > MAX_HIGHLIGHTED_LINES) return
    let cancelled = false
    highlightInBatches(
      blocks.flat(),
      language,
      // The highlighter's batches are as long as the blocks.
      (start, lines) =>
        setTokens((current) => {
          const next = [...current]
          for (let at = 0; at < lines.length; at += BLOCK) {
            next[(start + at) / BLOCK] = lines.slice(at, at + BLOCK)
          }
          return next
        }),
      () => cancelled,
    ).catch(() => {}) // Plain text is fine when a grammar fails to load.
    return () => {
      cancelled = true
    }
  }, [blocks, path, count, theme])

  const scroller = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `request` asks for the scroll again
  useEffect(() => {
    if (line === undefined) return
    const box = scroller.current
    const row = box?.querySelector(`[data-line="${line}"]`)
    if (box && row) centreIn(box, row)
  }, [line, request])

  const width = String(count).length
  return (
    <div
      ref={scroller}
      data-testid="file-text"
      className="baton-code min-h-0 flex-1 overflow-auto rounded-md border border-border bg-bg-elevated py-2 font-mono text-xs leading-5 select-text"
    >
      <div className="w-max min-w-full pr-3">
        {blocks.map((lines, n) => (
          <Lines
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks have no identity but their place
            key={n}
            start={n * BLOCK}
            lines={lines}
            tokens={tokens[n]}
            marked={line !== undefined && Math.floor((line - 1) / BLOCK) === n ? line : undefined}
            width={width}
          />
        ))}
      </div>
    </div>
  )
}

const MARKDOWN = /\.(md|markdown)$/i
/** Larger than this, a Markdown file opens as its source: drawing it would hold the window up. */
const MAX_PREVIEW_BYTES = 256 * 1024

const VIEW = 'rounded px-2 py-0.5 text-xs text-fg-muted aria-pressed:bg-fg/10 aria-pressed:text-fg'

export const IMAGE = /\.(png|jpe?g|gif|webp)$/i

/** A picture of the workspace, as large as fits. */
export function FileImage({ workspaceId, path }: { workspaceId: string; path: string }) {
  const image = useQuery({
    queryKey: ['file-image', workspaceId, path],
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      const { image } = unwrap(await window.api.invoke('files.image', { workspaceId, path }))
      return image ? `data:${image.type};base64,${image.data}` : null
    },
  })
  if (image.isPending) return <p className="m-auto text-sm text-fg-muted">Loading…</p>
  if (!image.data) {
    return <p className="m-auto text-sm text-fg-muted">This picture can’t be shown.</p>
  }
  return (
    <div
      data-testid="file-image"
      className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md border border-border bg-bg-elevated p-4"
    >
      <img src={image.data} alt={path} className="max-h-full max-w-full object-contain" />
    </div>
  )
}

const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/**
 * One of the workspace's files, read-only: where the file tree, quick open and search in files
 * lead. Markdown shows drawn, or as its source; it follows the file as it changes.
 */
export function FileTab({
  workspace,
  path,
  line,
  request,
}: {
  workspace: Workspace
  path: string
  line?: number
  request: number
}) {
  const file = useQuery<CommandOutput<'files.read'>, ProtocolError>({
    // Read again when the workspace's files change (useDiffChanges).
    queryKey: ['file', workspace.id, path],
    queryFn: async () =>
      unwrap(await window.api.invoke('files.read', { workspaceId: workspace.id, path })),
    staleTime: 0,
    retry: false,
  })
  // The choice between drawn and source lasts until the file is next opened.
  const [chosen, setChosen] = useState<{ request: number; source: boolean }>()
  const readable = file.data && !file.data.binary && !file.error
  const markdown = readable && MARKDOWN.test(path)
  const source =
    chosen?.request === request
      ? chosen.source
      : // Opened at a line, as from a search, it's the source that has lines.
        line !== undefined || (file.data?.size ?? 0) > MAX_PREVIEW_BYTES
  return (
    <section aria-label={`File ${path}`} className="flex min-h-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted select-text">
          {path}
        </p>
        {markdown && (
          <span className="flex shrink-0 gap-1">
            {(['Preview', 'Source'] as const).map((view) => (
              <button
                key={view}
                type="button"
                aria-pressed={source === (view === 'Source')}
                onClick={() => setChosen({ request, source: view === 'Source' })}
                className={VIEW}
              >
                {view}
              </button>
            ))}
          </span>
        )}
      </div>
      {file.error ? (
        <p role="alert" className="text-sm text-danger">
          {file.error.message}
        </p>
      ) : !file.data ? (
        <p className="m-auto text-sm text-fg-muted">Loading…</p>
      ) : file.data.binary && IMAGE.test(path) ? (
        <FileImage workspaceId={workspace.id} path={path} />
      ) : file.data.binary ? (
        <p className="m-auto text-sm text-fg-muted">
          This file isn’t text ({sizeText(file.data.size)}).
        </p>
      ) : (
        <>
          {file.data.truncated && (
            <p className="text-xs text-warning">
              Only the first 1 MB of {sizeText(file.data.size)} is shown.
            </p>
          )}
          {markdown && !source ? (
            <div
              data-testid="file-preview"
              className="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-bg-elevated p-4 text-sm select-text"
            >
              <Markdown text={file.data.text} />
            </div>
          ) : (
            <FileText path={path} text={file.data.text} line={line} request={request} />
          )}
        </>
      )}
    </section>
  )
}
