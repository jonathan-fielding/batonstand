import type { SlashCommand } from '@batonstand/protocol'
import { useEffect, useRef } from 'react'

/** The agent's `/` commands that answer what's typed. */
export function CommandMenu({
  items,
  status,
  selected,
  onPick,
  onHover,
}: {
  items: readonly SlashCommand[]
  /** Shown while there's nothing to list. */
  status: string
  selected: number
  onPick: (command: SlashCommand) => void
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
      aria-label="Commands"
      className="absolute right-0 bottom-full left-0 z-50 mb-1 max-h-64 overflow-y-auto rounded-md border border-border bg-bg-elevated p-1 shadow-lg"
    >
      {items.length === 0 && <p className="px-2 py-1 text-xs text-fg-muted">{status}</p>}
      {items.map((command, i) => (
        <div
          key={command.name}
          role="option"
          aria-selected={i === selected}
          tabIndex={-1}
          title={command.description}
          // Before the editor loses the cursor.
          onPointerDown={(event) => {
            event.preventDefault()
            onPick(command)
          }}
          onPointerMove={() => onHover(i)}
          className={`flex cursor-default items-baseline gap-2 rounded px-2 py-1 ${i === selected ? 'bg-fg/10' : ''}`}
        >
          <span className="max-w-[60%] shrink-0 truncate text-xs">/{command.name}</span>
          {command.argumentHint && (
            <span className="max-w-[30%] shrink-0 truncate text-[10px] text-fg-muted">
              {command.argumentHint}
            </span>
          )}
          <span className="min-w-0 truncate text-[10px] text-fg-muted">{command.description}</span>
        </div>
      ))}
    </div>
  )
}
