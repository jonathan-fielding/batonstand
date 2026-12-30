import type { FoundFile, FoundMention } from '@batonstand/protocol'
import { File, Folder, Puzzle, Search, Shapes } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { MentionItem, MentionRepository, MentionTemplate } from './text.ts'

/** `text` from `start` in the path: matched characters stay strong, the rest fade. */
function Highlighted({
  text,
  start,
  matched,
}: {
  text: string
  start: number
  matched: ReadonlySet<number>
}) {
  if (matched.size === 0) return text
  // Runs of matched or unmatched characters.
  const runs: { text: string; match: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const match = matched.has(start + i)
    const last = runs.at(-1)
    if (last?.match === match) last.text += text[i]
    else runs.push({ text: text[i] as string, match })
  }
  return runs.map((run, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: runs are in a fixed order
    <span key={i} className={run.match ? '' : 'opacity-50'}>
      {run.text}
    </span>
  ))
}

/** A file's row: its name first, then its folder. */
function FileRow({ file }: { file: FoundFile }) {
  const folder = file.path.endsWith('/')
  const path = folder ? file.path.slice(0, -1) : file.path
  const nameAt = path.lastIndexOf('/') + 1
  const matched = new Set(file.indices)
  const Icon = folder ? Folder : File
  return (
    <>
      <Icon className="size-3 shrink-0 self-center text-fg-muted" aria-hidden />
      <span className="max-w-full shrink-0 truncate text-xs">
        <Highlighted text={path.slice(nameAt)} start={nameAt} matched={matched} />
        {folder && '/'}
      </span>
      <span className="min-w-0 truncate text-[10px] text-fg-muted">
        <Highlighted text={path.slice(0, nameAt)} start={0} matched={matched} />
      </span>
    </>
  )
}

/** A repository the change can read for context, rather than a file in this workspace. */
function RepositoryRow({ repository }: { repository: MentionRepository }) {
  return (
    <>
      <Search className="size-3 shrink-0 self-center text-fg-muted" aria-hidden />
      <span className="max-w-full shrink-0 truncate text-xs">{repository.name}</span>
      <span className="ml-auto shrink-0 text-[10px] text-fg-muted">Read for context</span>
    </>
  )
}

function TemplateRow({ template }: { template: MentionTemplate }) {
  return (
    <>
      <Shapes className="size-3 shrink-0 self-center text-fg-muted" aria-hidden />
      <span className="max-w-full shrink-0 truncate text-xs">{template.name}</span>
      <span className="min-w-0 truncate text-[10px] text-fg-muted">{template.description}</span>
      <span className="ml-auto shrink-0 text-[10px] text-fg-muted">Artifact template</span>
    </>
  )
}

/** What an extension found, with the extension that found it. */
function ExtensionRow({ found }: { found: FoundMention }) {
  return (
    <>
      <Puzzle className="size-3 shrink-0 self-center text-fg-muted" aria-hidden />
      <span className="max-w-full shrink-0 truncate text-xs">{found.label}</span>
      <span className="min-w-0 truncate text-[10px] text-fg-muted">{found.detail}</span>
      <span className="ml-auto shrink-0 text-[10px] text-fg-muted">{found.name}</span>
    </>
  )
}

const keyOf = (item: MentionItem) => {
  if (item.kind === 'repository') return `repository:${item.repository.id}`
  if (item.kind === 'file') return item.file.path
  if (item.kind === 'template') return `template:${item.template.id}`
  return `${item.found.extension}:${item.found.provider}:${item.found.id}`
}

/**
 * What matches the text after an `@`, the workspace's files and artifact
 * templates; or after a `#`, what extensions found.
 */
export function MentionMenu({
  sigil,
  items,
  selected,
  onPick,
  onHover,
}: {
  sigil: '@' | '#'
  items: readonly MentionItem[]
  selected: number
  onPick: (item: MentionItem) => void
  onHover: (index: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  return (
    <div
      ref={list}
      role="listbox"
      aria-label={sigil === '@' ? 'Files to mention' : 'Things to mention'}
      className="absolute right-0 bottom-full left-0 z-50 mb-1 max-h-64 overflow-y-auto rounded-md border border-border bg-bg-elevated p-1 shadow-lg"
    >
      {items.length === 0 && (
        <p className="px-2 py-1 text-xs text-fg-muted">
          {sigil === '@' ? 'No matching files' : 'No matches'}
        </p>
      )}
      {items.map((item, i) => (
        <div
          key={keyOf(item)}
          role="option"
          aria-selected={i === selected}
          tabIndex={-1}
          // Before the editor loses the cursor.
          onPointerDown={(event) => {
            event.preventDefault()
            onPick(item)
          }}
          onPointerMove={() => onHover(i)}
          className={`flex cursor-default items-baseline gap-2 rounded px-2 py-1 ${i === selected ? 'bg-fg/10' : ''}`}
        >
          {item.kind === 'repository' && <RepositoryRow repository={item.repository} />}
          {item.kind === 'file' && <FileRow file={item.file} />}
          {item.kind === 'template' && <TemplateRow template={item.template} />}
          {item.kind === 'extension' && <ExtensionRow found={item.found} />}
        </div>
      ))}
    </div>
  )
}
