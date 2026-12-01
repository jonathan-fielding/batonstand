import { type DiffHunk, type DiffSide, MAX_COMMENT_LINES } from '@batonstand/protocol'
import {
  type CSSProperties,
  Fragment,
  type MouseEvent,
  memo,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { tokenStyle } from '../transcript/CodeBlock.tsx'
import {
  highlightInBatches,
  languageForPath,
  type Token,
  useCodeTheme,
} from '../transcript/highlight.ts'
import {
  chunk,
  type DiffLine,
  diffSections,
  highlightJobs,
  keysOf,
  lineKey,
  type SplitRow,
  splitRows,
} from './rows.ts'

export type DiffMode = 'inline' | 'split'

/** A run of lines on one side of a diff. */
export interface DiffSelection {
  side: DiffSide
  startLine: number
  endLine: number
}

/** Something shown under a line, such as a comment. */
export interface DiffNote {
  key: string
  side: DiffSide
  line: number
  content: ReactNode
}

/** Notes by the key of the line they're under. */
type Notes = ReadonlyMap<string, readonly DiffNote[]>

/** Rows drawn together; the browser skips the layout of those off screen. */
const ROWS_PER_CHUNK = 60
/** `leading-5`: a row that doesn't wrap, in pixels. */
const ROW_HEIGHT = 20

const BACKGROUND = { added: 'bg-diff-added', removed: 'bg-diff-removed', context: '' }
const GUTTER = 'pr-2 text-right text-fg-muted/60 select-none'
/** Wraps between words where it can, and anywhere where it must. */
const CODE = 'min-w-0 whitespace-pre-wrap wrap-anywhere pr-2'

type Tokens = WeakMap<DiffLine, Token[]>

function Code({ line, tokens }: { line: DiffLine; tokens: Tokens }) {
  const colored = tokens.get(line)
  return (
    <>
      {colored
        ? colored.map((token, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity but their place
            <span key={i} style={tokenStyle(token)}>
              {token.content}
            </span>
          ))
        : line.text}
      {line.noNewline && (
        <span className="ml-2 text-fg-muted/60 italic select-none">no newline at end of file</span>
      )}
    </>
  )
}

interface RowProps {
  tokens: Tokens
  /** Line numbers can be picked, to comment on their lines. */
  pickable: boolean
  selected?: DiffSelection
}

const isSelected = (selected: DiffSelection | undefined, side: DiffSide, line?: number) =>
  line !== undefined &&
  selected?.side === side &&
  line >= selected.startLine &&
  line <= selected.endLine

function Gutter({
  side,
  line,
  pickable,
  className,
}: {
  side: DiffSide
  line: number | undefined
  pickable: boolean
  className: string
}) {
  if (line === undefined || !pickable) return <span className={className}>{line}</span>
  return (
    <button
      type="button"
      // Thousands of tab stops would bury the rest of the page.
      tabIndex={-1}
      data-pick-side={side}
      data-pick-line={line}
      aria-label={`Comment on ${side === 'old' ? 'old ' : ''}line ${line}`}
      title="Comment (drag for several lines)"
      className={`${className} cursor-pointer hover:bg-accent/30 hover:text-fg`}
    >
      {line}
    </button>
  )
}

function InlineRow({ line, tokens, pickable, selected }: RowProps & { line: DiffLine }) {
  const marked = isSelected(selected, 'old', line.old) || isSelected(selected, 'new', line.new)
  const background = marked ? 'bg-accent/20' : BACKGROUND[line.kind]
  return (
    <div
      data-change={line.kind === 'context' ? undefined : line.kind}
      data-selected={marked || undefined}
      className={`grid grid-cols-[var(--baton-gutter)_var(--baton-gutter)_2ch_minmax(0,1fr)] ${background}`}
    >
      <Gutter side="old" line={line.old} pickable={pickable} className={GUTTER} />
      <Gutter side="new" line={line.new} pickable={pickable} className={GUTTER} />
      <span className="text-center text-fg-muted select-none">
        {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ''}
      </span>
      <span className={CODE}>
        <Code line={line} tokens={tokens} />
      </span>
    </div>
  )
}

function Side({
  side,
  line,
  tokens,
  pickable,
  selected,
}: RowProps & { side: 'left' | 'right'; line: DiffLine | undefined }) {
  const file = side === 'left' ? 'old' : 'new'
  const number = line?.[file]
  const marked = isSelected(selected, file, number)
  const background = marked ? 'bg-accent/20' : line ? BACKGROUND[line.kind] : 'bg-fg/5'
  return (
    <>
      <Gutter
        side={file}
        line={number}
        pickable={pickable}
        className={`${GUTTER} ${background} ${side === 'right' ? 'border-l border-border' : ''}`}
      />
      <span
        data-side={side}
        data-change={line && line.kind !== 'context' ? line.kind : undefined}
        data-selected={marked || undefined}
        className={`${CODE} pl-1 ${background}`}
      >
        {line && <Code line={line} tokens={tokens} />}
      </span>
    </>
  )
}

function NoteList({ keys, notes }: { keys: string[]; notes: Notes | undefined }) {
  return keys.flatMap((key) =>
    (notes?.get(key) ?? []).map((note) => (
      <div key={note.key} className="border-y border-border bg-bg p-2">
        {note.content}
      </div>
    )),
  )
}

type Rows = { mode: 'inline'; rows: DiffLine[] } | { mode: 'split'; rows: SplitRow[] }

const linesIn = ({ mode, rows }: Rows): DiffLine[] =>
  mode === 'inline'
    ? rows
    : rows
        .flatMap(({ left, right }) => [left, right !== left ? right : undefined])
        .filter((line) => line !== undefined)

/** How many of a chunk's lines have their colours. */
const colored = (content: Rows, tokens: Tokens): number =>
  linesIn(content).filter((line) => tokens.has(line)).length

const Chunk = memo(function Chunk({
  content,
  tokens,
  pickable,
  selected,
  notes,
}: RowProps & {
  content: Rows
  /** Goes up as lines in here are highlighted, so only those chunks draw again. */
  colored: number
  notes?: Notes
}) {
  return (
    <div
      className="[content-visibility:auto]"
      style={{ containIntrinsicSize: `auto ${content.rows.length * ROW_HEIGHT}px` }}
    >
      {content.mode === 'inline'
        ? content.rows.map((line) => (
            <Fragment key={`${line.old}:${line.new}`}>
              <InlineRow line={line} tokens={tokens} pickable={pickable} selected={selected} />
              {notes && <NoteList keys={keysOf(line)} notes={notes} />}
            </Fragment>
          ))
        : content.rows.map(({ left, right }) => (
            <Fragment key={`${left?.old}:${right?.new}`}>
              <div className="grid grid-cols-[var(--baton-gutter)_minmax(0,1fr)_var(--baton-gutter)_minmax(0,1fr)]">
                <Side side="left" line={left} {...{ tokens, pickable, selected }} />
                <Side side="right" line={right} {...{ tokens, pickable, selected }} />
              </div>
              {notes && (
                <NoteList
                  keys={[
                    ...(left?.old === undefined ? [] : [lineKey('old', left.old)]),
                    ...(right?.new === undefined ? [] : [lineKey('new', right.new)]),
                  ]}
                  notes={notes}
                />
              )}
            </Fragment>
          ))}
    </div>
  )
})

/** The line number under the pointer, if it's on one that can be picked. */
function pickedLine(target: EventTarget): { side: DiffSide; line: number } | undefined {
  const gutter = (target as Element).closest<HTMLElement>('[data-pick-line]')
  if (!gutter) return undefined
  return { side: gutter.dataset.pickSide as DiffSide, line: Number(gutter.dataset.pickLine) }
}

/** The lines from `anchor` to `line`, at most as many as a comment can cover. */
function rangeOf(side: DiffSide, anchor: number, line: number): DiffSelection {
  const reach = MAX_COMMENT_LINES - 1
  const end = Math.min(anchor + reach, Math.max(anchor - reach, line))
  return { side, startLine: Math.min(anchor, end), endLine: Math.max(anchor, end) }
}

/** Picking lines by their numbers: a click, a drag across several, or ⇧click to extend. */
function usePicking(
  selection: DiffSelection | undefined,
  onSelect: ((selection: DiffSelection) => void) | undefined,
) {
  const [drag, setDrag] = useState<{ side: DiffSide; anchor: number; line: number }>()
  useEffect(() => {
    if (!drag) return
    const done = () => {
      setDrag(undefined)
      onSelect?.(rangeOf(drag.side, drag.anchor, drag.line))
    }
    window.addEventListener('pointerup', done)
    return () => window.removeEventListener('pointerup', done)
  }, [drag, onSelect])

  return {
    selected: drag ? rangeOf(drag.side, drag.anchor, drag.line) : selection,
    onPointerDown(event: PointerEvent) {
      const picked = pickedLine(event.target)
      if (!picked || !onSelect || event.button !== 0) return false
      // No text selection while dragging over the numbers.
      event.preventDefault()
      const extending = event.shiftKey && selection?.side === picked.side
      const anchor = !extending
        ? picked.line
        : picked.line < selection.startLine
          ? selection.endLine
          : selection.startLine
      setDrag({ side: picked.side, anchor, line: picked.line })
      return true
    },
    onPointerOver(event: PointerEvent) {
      if (!drag) return
      const picked = pickedLine(event.target)
      if (picked?.side === drag.side && picked.line !== drag.line) {
        setDrag({ ...drag, line: picked.line })
      }
    },
    /** Pressing ↵ or space on a line number: a click without a pointer. */
    onClick(event: MouseEvent) {
      const picked = event.detail === 0 ? pickedLine(event.target) : undefined
      if (picked) onSelect?.(rangeOf(picked.side, picked.line, picked.line))
    },
  }
}

/** Selecting text on one side leaves the other side out. */
function selectOneSide(event: PointerEvent<HTMLElement>) {
  const side = (event.target as Element).closest('[data-side]')?.getAttribute('data-side')
  if (side) event.currentTarget.dataset.selecting = side
}

/**
 * One file's diff, inline or side by side, wrapped and highlighted. It
 * stays smooth with many thousands of lines: rows are drawn in chunks the browser only lays
 * out near the screen, and highlighting fills in a batch at a time.
 */
export function FileDiffView({
  path,
  hunks,
  mode,
  notes,
  selection,
  onSelect,
}: {
  path: string
  hunks: readonly DiffHunk[]
  mode: DiffMode
  /** Shown under their lines; those whose line isn't in the diff don't show. */
  notes?: readonly DiffNote[]
  selection?: DiffSelection
  /** Lets lines be picked by their numbers. */
  onSelect?: (selection: DiffSelection) => void
}) {
  const file = useMemo(
    () => ({ sections: diffSections(hunks), tokens: new WeakMap() as Tokens }),
    [hunks],
  )
  const sections = useMemo(
    () =>
      file.sections.map(({ header, lines }) => {
        const chunks: Rows[] =
          mode === 'inline'
            ? chunk(lines, ROWS_PER_CHUNK).map((rows) => ({ mode, rows }))
            : chunk(splitRows(lines), ROWS_PER_CHUNK).map((rows) => ({ mode, rows }))
        return { header, chunks }
      }),
    [file, mode],
  )

  const [, setBatches] = useState(0)
  const language = languageForPath(path)
  const theme = useCodeTheme()
  // biome-ignore lint/correctness/useExhaustiveDependencies: another theme, other colours
  useEffect(() => {
    if (!language) return
    let current = true
    void (async () => {
      for (const job of highlightJobs(file.sections)) {
        await highlightInBatches(
          job.text,
          language,
          (start, tokens) => {
            tokens.forEach((line, i) => {
              const target = job.targets[start + i]
              if (target) file.tokens.set(target, line)
            })
            setBatches((n) => n + 1)
          },
          () => !current,
        )
        if (!current) return
      }
    })().catch(() => {}) // Plain text is fine when a grammar fails to load.
    return () => {
      current = false
    }
  }, [file, language, theme])

  const picking = usePicking(selection, onSelect)
  const byLine = new Map<string, DiffNote[]>()
  for (const note of notes ?? []) {
    const key = lineKey(note.side, note.line)
    byLine.set(key, [...(byLine.get(key) ?? []), note])
  }
  /** What a chunk needs of the notes and the selection: nothing, usually, so it stays as is. */
  const extras = (content: Rows) => {
    if (byLine.size === 0 && !picking.selected) return {}
    const keys = new Set(linesIn(content).flatMap(keysOf))
    const mine = [...byLine].filter(([key]) => keys.has(key))
    const selected = picking.selected
    let touches = false
    if (selected) {
      for (let line = selected.startLine; line <= selected.endLine && !touches; line++) {
        touches = keys.has(lineKey(selected.side, line))
      }
    }
    return {
      notes: mine.length > 0 ? new Map(mine) : undefined,
      selected: touches ? selected : undefined,
    }
  }

  const widest = Math.max(
    1,
    ...hunks.map((h) => Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)),
  )

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it hears the line numbers' events
    // biome-ignore lint/a11y/useKeyWithClickEvents: the line numbers are buttons
    <div
      data-testid="file-diff"
      data-mode={mode}
      onPointerDown={(event) => {
        if (!picking.onPointerDown(event)) selectOneSide(event)
      }}
      onPointerOver={picking.onPointerOver}
      onClick={picking.onClick}
      className="baton-code baton-diff font-mono text-xs leading-5 select-text"
      style={{ '--baton-gutter': `${String(widest).length + 2}ch` } as CSSProperties}
    >
      {sections.map((section, s) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: sections are in a fixed order
        <section key={s}>
          <h3 className="truncate border-y border-border bg-bg-elevated px-2 py-0.5 text-fg-muted select-none">
            {section.header}
          </h3>
          {section.chunks.map((content, c) => (
            <Chunk
              // biome-ignore lint/suspicious/noArrayIndexKey: chunks are in a fixed order
              key={c}
              content={content}
              tokens={file.tokens}
              colored={colored(content, file.tokens)}
              pickable={onSelect !== undefined}
              {...extras(content)}
            />
          ))}
        </section>
      ))}
    </div>
  )
}
