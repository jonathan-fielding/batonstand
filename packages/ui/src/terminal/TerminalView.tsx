import '@xterm/xterm/css/xterm.css'
import { ANSI_COLORS, type TerminalOutput, type TerminalSize } from '@batonstand/protocol'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { type ITheme, Terminal } from '@xterm/xterm'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { withStyleNonce } from './style-nonce.ts'

export interface TerminalViewProps {
  /** Starts receiving output at this size; returns how to stop. */
  subscribe: (size: TerminalSize, listener: (output: TerminalOutput) => void) => () => void
  /** Keys typed or text pasted. */
  onInput: (data: string) => void
  onResize: (size: TerminalSize) => void
  /** Changing it moves the keyboard focus to the terminal. */
  focusRequest?: number
  /** Lines of history kept; read when the terminal is made. */
  scrollback?: number
}

/** Mac line editing: word and line movement and deletion, as Terminal.app does them. */
const KEYS: Record<string, string> = {
  'alt+ArrowLeft': '\x1bb',
  'alt+ArrowRight': '\x1bf',
  'meta+ArrowLeft': '\x01',
  'meta+ArrowRight': '\x05',
  'meta+Backspace': '\x15',
}

/** A CSS variable of the theme's, as the element has it. */
const variable = (element: Element, name: string) =>
  getComputedStyle(element).getPropertyValue(`--baton-${name}`).trim() || undefined

/** The theme's colours for the terminal. */
function themeColors(element: Element): ITheme {
  const token = (name: string) => variable(element, name)
  return {
    background: token('terminal-background'),
    foreground: token('terminal-foreground'),
    cursor: token('terminal-cursor'),
    cursorAccent: token('terminal-background'),
    selectionBackground: token('border'),
    ...Object.fromEntries(ANSI_COLORS.map((color, n) => [color, token(`terminal-ansi-${n}`)])),
  }
}

const themeFont = (element: Element) =>
  variable(element, 'font-mono') ?? 'ui-monospace, SFMono-Regular, Menlo, monospace'

/**
 * The buffer's text and selection, for end-to-end tests (the screen is drawn, not made of
 * elements).
 */
export type TerminalElement = HTMLDivElement & {
  terminalText?: () => string
  terminalSelection?: () => string
}

const FIND_BUTTON = 'rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg'

/**
 * Find in the terminal (⌘F): the match is selected and scrolled to. It starts from the latest
 * output: ↵ goes to older matches, ⇧↵ to newer ones.
 */
function FindBar({
  asked,
  find,
  reset,
  onClose,
}: {
  /** Each change brings the keyboard back to the field. */
  asked: number
  /** Selects the next match from the selected one; false if there is none anywhere. */
  find: (term: string, newer: boolean) => boolean
  /** Forgets the selected match, so a search starts again from the end. */
  reset: () => void
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [missed, setMissed] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!asked) return
    field.current?.focus()
    field.current?.select()
  }, [asked])
  const step = (newer: boolean) => {
    if (term) setMissed(!find(term, newer))
  }
  return (
    <search className="absolute top-0 right-0 flex items-center gap-1 rounded-md border border-border bg-bg-elevated px-1.5 py-1 shadow-lg">
      <input
        ref={field}
        aria-label="Find in terminal"
        placeholder="Find"
        value={term}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value
          setTerm(next)
          reset()
          setMissed(next !== '' && !find(next, false))
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            step(event.shiftKey)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }
        }}
        className="w-40 bg-transparent text-xs outline-none select-text"
      />
      {missed && <span className="text-xs text-fg-muted">No matches</span>}
      <button
        type="button"
        aria-label="Older match"
        title="Older match (↵)"
        onClick={() => step(false)}
        className={FIND_BUTTON}
      >
        <ChevronUp className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Newer match"
        title="Newer match (⇧↵)"
        onClick={() => step(true)}
        className={FIND_BUTTON}
      >
        <ChevronDown className="size-3.5" aria-hidden />
      </button>
      <button type="button" aria-label="Close find" onClick={onClose} className={FIND_BUTTON}>
        <X className="size-3.5" aria-hidden />
      </button>
    </search>
  )
}

/** One terminal, drawn by xterm.js. Remount it (`key`) to show another. */
export function TerminalView(props: TerminalViewProps) {
  const container = useRef<TerminalElement>(null)
  const shown = useRef<Terminal>(null)
  const searcher = useRef<SearchAddon>(null)
  /** Zero while the find bar is closed; goes up each time ⌘F asks for it. */
  const [finding, setFinding] = useState(0)
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    const element = container.current
    if (!element) return
    const terminal = new Terminal({
      fontFamily: themeFont(element),
      fontSize: 12,
      scrollback: latest.current.scrollback ?? 5000,
      theme: themeColors(element),
      minimumContrastRatio: 4.5,
      macOptionClickForcesSelection: true,
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    const search = new SearchAddon()
    terminal.loadAddon(search)
    searcher.current = search
    // ⌘-click opens a link; the main process hands the new window to the default browser.
    terminal.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (event.metaKey) window.open(uri, '_blank', 'noopener')
      }),
    )
    withStyleNonce(() => {
      terminal.open(element)
      // Drawing on a canvas is fast, and needs none of the inline styles the page blocks.
      try {
        const webgl = new WebglAddon()
        webgl.onContextLoss(() => withStyleNonce(() => webgl.dispose()))
        terminal.loadAddon(webgl)
      } catch (error) {
        console.warn('[terminal] drawing without WebGL:', error)
      }
    })
    shown.current = terminal
    element.terminalText = () => {
      const buffer = terminal.buffer.active
      let text = ''
      for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row)
        if (row > 0 && !line?.isWrapped) text += '\n'
        text += line?.translateToString(true) ?? ''
      }
      return text
    }
    element.terminalSelection = () => terminal.getSelection()
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || event.ctrlKey || event.shiftKey) return true
      // ⌘T and ⌘W are the panel's, around this view.
      if (event.metaKey && !event.altKey && (event.key === 't' || event.key === 'w')) return false
      if (event.metaKey && !event.altKey && event.key === 'f') {
        setFinding((times) => times + 1)
        event.preventDefault()
        return false
      }
      if (event.metaKey && !event.altKey && event.key === 'k') {
        terminal.clear()
        event.preventDefault()
        return false
      }
      const modifier = event.metaKey ? 'meta' : event.altKey ? 'alt' : undefined
      const send = modifier && KEYS[`${modifier}+${event.key}`]
      if (!send) return true
      latest.current.onInput(send)
      event.preventDefault()
      return false
    })
    terminal.onData((data) => latest.current.onInput(data))

    let stop: (() => void) | undefined
    /** Fits the terminal to its box; the first time, starts the output at that size. */
    const refit = () => {
      if (element.clientWidth === 0 || element.clientHeight === 0) return
      fit.fit()
      if (stop) return
      terminal.onResize((size) => latest.current.onResize(size))
      stop = latest.current.subscribe({ cols: terminal.cols, rows: terminal.rows }, (output) => {
        if (output.kind === 'snapshot') terminal.reset()
        terminal.write(output.data)
      })
    }
    const resized = new ResizeObserver(refit)
    resized.observe(element)
    refit()
    // Follows the app's theme.
    const themed = new MutationObserver(() => {
      terminal.options.theme = themeColors(element)
      const font = themeFont(element)
      if (font !== terminal.options.fontFamily) {
        terminal.options.fontFamily = font
        refit()
      }
    })
    themed.observe(document.documentElement, { attributes: true })

    return () => {
      resized.disconnect()
      themed.disconnect()
      stop?.()
      shown.current = null
      searcher.current = null
      terminal.dispose()
    }
  }, [])

  useEffect(() => {
    if (props.focusRequest) shown.current?.focus()
  }, [props.focusRequest])

  return (
    <div className="relative h-full w-full">
      <div
        ref={container}
        data-testid="terminal"
        className="h-full w-full overflow-hidden bg-(--baton-terminal-background)"
      />
      {finding > 0 && (
        <FindBar
          asked={finding}
          find={(term, newer) => {
            const options = { caseSensitive: false }
            return newer
              ? (searcher.current?.findNext(term, options) ?? false)
              : (searcher.current?.findPrevious(term, options) ?? false)
          }}
          reset={() => shown.current?.clearSelection()}
          onClose={() => {
            setFinding(0)
            shown.current?.clearSelection()
            shown.current?.focus()
          }}
        />
      )}
    </div>
  )
}
