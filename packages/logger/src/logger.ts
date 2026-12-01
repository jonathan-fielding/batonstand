import { format } from 'node:util'

type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogSink {
  write(text: string): void
}

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
  /** A logger that prefixes every line with `[scope]`. */
  child(scope: string): Logger
}

/** `2026-11-27T09:15:02.481Z INFO  [scope] message`. Continuation lines are indented. */
export function formatLine(
  level: string,
  args: unknown[],
  scope?: string,
  now = new Date(),
): string {
  const text = format(...args).replace(/\n/g, '\n    ')
  const label = level.toUpperCase().padEnd(5)
  return `${now.toISOString()} ${label} ${scope ? `[${scope}] ` : ''}${text}\n`
}

export function createLogger(sink: LogSink, scope?: string): Logger {
  const at =
    (level: LogLevel) =>
    (...args: unknown[]) =>
      sink.write(formatLine(level, args, scope))
  return {
    debug: at('debug'),
    info: at('info'),
    warn: at('warn'),
    error: at('error'),
    child: (child) => createLogger(sink, scope ? `${scope}:${child}` : child),
  }
}

type ConsoleMethod = 'debug' | 'log' | 'info' | 'warn' | 'error'

/**
 * Copies `console` output into a sink, keeping the original output (the dev terminal).
 * Returns a function that restores `console`.
 */
export function teeConsole(sink: LogSink): () => void {
  const methods: [ConsoleMethod, LogLevel][] = [
    ['debug', 'debug'],
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
  ]
  const originals = methods.map(([method]) => [method, console[method]] as const)
  for (const [method, level] of methods) {
    const original = console[method]
    console[method] = (...args: unknown[]) => {
      original.apply(console, args)
      try {
        sink.write(formatLine(level, args))
      } catch {
        // Logging must never take the app down.
      }
    }
  }
  return () => {
    for (const [method, original] of originals) console[method] = original
  }
}

/**
 * Splits a byte stream into lines and writes each with a timestamp and a label, such as a child
 * process's stdout. Call `flush()` when the stream ends to keep a last line without a newline.
 */
export function createLineWriter(sink: LogSink, label: string) {
  let partial = ''
  return {
    push(chunk: Buffer | string): void {
      const text = partial + chunk.toString()
      const lines = text.split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) sink.write(formatLine(label, [line]))
    },
    flush(): void {
      if (partial) sink.write(formatLine(label, [partial]))
      partial = ''
    },
  }
}
