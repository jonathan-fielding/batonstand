import type { SpotlightLine } from '@batonstand/protocol'
import { useEffect, useRef } from 'react'

const COLOURS: Record<SpotlightLine['level'], string> = {
  info: '',
  warning: 'text-warning',
  error: 'text-danger',
}

/** What Spotlight has done, newest at the bottom. */
export function SpotlightLog({ lines }: { lines: SpotlightLine[] }) {
  const list = useRef<HTMLDivElement>(null)
  /** Whether to keep to the bottom: not while the user has scrolled up to read. */
  const following = useRef(true)
  const last = lines.at(-1)
  useEffect(() => {
    const element = list.current
    if (element && last && following.current) element.scrollTop = element.scrollHeight
  }, [last])
  return (
    <div
      ref={list}
      role="log"
      aria-label="Spotlight log"
      onScroll={(event) => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
        following.current = scrollHeight - scrollTop - clientHeight < 8
      }}
      className="mb-3 min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-bg p-2 font-mono text-xs select-text"
    >
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are plain text, added at the end
        <p key={`${line.at}-${index}`} className={`break-words ${COLOURS[line.level]}`}>
          <span className="text-fg-muted">
            {new Date(line.at).toLocaleTimeString([], { hour12: false })}
          </span>{' '}
          {line.text}
        </p>
      ))}
    </div>
  )
}
