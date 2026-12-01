import { structuredPatch } from 'diff'

/** A unified-diff hunk, as Claude Code's `structuredPatch` and the `diff` package give them. */
export interface Hunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** Each line starts with ' ', '+' or '-'. */
  lines: string[]
}

const isHunk = (value: unknown): value is Hunk =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as Hunk).lines) &&
  typeof (value as Hunk).oldStart === 'number'

/** The hunks in a result's `structuredPatch`, if it has a usable one. */
export function hunksFrom(structured: unknown): Hunk[] | undefined {
  const patch = (structured as { structuredPatch?: unknown } | null)?.structuredPatch
  return Array.isArray(patch) && patch.length > 0 && patch.every(isHunk) ? patch : undefined
}

/** Hunks computed from an edit's old and new text, when there's no real patch. */
export function diffHunks(oldText: string, newText: string): Hunk[] {
  const { hunks } = structuredPatch('a', 'b', oldText, newText, '', '', { context: 3 })
  // Drop "\ No newline at end of file" markers: an edit's strings rarely end in one.
  return hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.filter((l) => !l.startsWith('\\')) }))
}

/** A whole new file as one all-added hunk. */
export function addedHunk(content: string): Hunk {
  const lines = content.split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return {
    oldStart: 0,
    oldLines: 0,
    newStart: 1,
    newLines: lines.length,
    lines: lines.map((l) => `+${l}`),
  }
}

export function countChanges(hunks: readonly Hunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

export function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="font-mono text-xs">
      <span className="text-diff-added-fg">+{added}</span>{' '}
      <span className="text-diff-removed-fg">−{removed}</span>
    </span>
  )
}

const LINE_CLASS: Record<string, string> = {
  '+': 'bg-diff-added',
  '-': 'bg-diff-removed',
}

/** An inline unified diff: word-wrapped, no file header, old and new line numbers. */
export function DiffView({
  hunks,
  className = '',
}: {
  hunks: readonly Hunk[]
  className?: string
}) {
  return (
    <div className={`overflow-y-auto font-mono text-xs leading-5 ${className}`} data-testid="diff">
      {hunks.map((hunk, h) => {
        let oldLine = hunk.oldStart
        let newLine = hunk.newStart
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: hunks are in a fixed order
          <div key={h} className={h > 0 ? 'mt-1 border-t border-border pt-1' : ''}>
            {hunk.lines.map((line, n) => {
              const sign = line[0] ?? ' '
              const shownOld = sign === '+' ? '' : oldLine++
              const shownNew = sign === '-' ? '' : newLine++
              return (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity but their place
                  key={n}
                  data-change={sign === '+' ? 'added' : sign === '-' ? 'removed' : undefined}
                  className={`flex ${LINE_CLASS[sign] ?? ''}`}
                >
                  <span className="w-8 shrink-0 pr-1 text-right text-fg-muted/60 select-none">
                    {shownOld}
                  </span>
                  <span className="w-8 shrink-0 pr-1 text-right text-fg-muted/60 select-none">
                    {shownNew}
                  </span>
                  <span className="w-4 shrink-0 text-center text-fg-muted select-none">
                    {sign === ' ' ? '' : sign === '-' ? '−' : sign}
                  </span>
                  <span className="min-w-0 whitespace-pre-wrap break-all">{line.slice(1)}</span>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
