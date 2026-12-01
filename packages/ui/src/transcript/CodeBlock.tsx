import { type CSSProperties, useEffect, useState } from 'react'
import { highlight, type Language, type Token, useCodeTheme } from './highlight.ts'

interface CodeBlockProps {
  code: string
  language?: Language
  /** Shows line numbers, starting here. */
  firstLine?: number
  className?: string
}

/** A token's colour, set through the CSSOM. */
export const tokenStyle = (token: Token): CSSProperties | undefined =>
  token.color ? { color: token.color } : undefined

/** Code in a mono block, highlighted once its language has loaded (plain until then). */
export function CodeBlock({ code, language, firstLine, className = '' }: CodeBlockProps) {
  const [done, setDone] = useState<{ code: string; language: Language; tokens: Token[][] }>()
  // The old colours stay until the new theme's are ready.
  const tokens = done && done.code === code && done.language === language ? done.tokens : null
  const theme = useCodeTheme()
  // biome-ignore lint/correctness/useExhaustiveDependencies: another theme, other colours
  useEffect(() => {
    if (!language) return
    let current = true
    highlight(code, language).then(
      (lines) => current && setDone({ code, language, tokens: lines }),
      () => {}, // Plain text is fine when a grammar fails to load.
    )
    return () => {
      current = false
    }
  }, [code, language, theme])

  const lines: Token[][] = [...(tokens ?? code.split('\n').map((line) => [{ content: line }]))]
  // A trailing newline isn't an extra line.
  if (lines.length > 1 && lines.at(-1)?.every((t) => !t.content)) lines.pop()
  const width = firstLine === undefined ? 0 : String(firstLine + lines.length - 1).length

  return (
    <pre
      className={`baton-code overflow-x-auto font-mono text-xs leading-5 ${className}`}
      data-language={language}
      data-highlighted={tokens ? 'true' : undefined}
    >
      <code>
        {lines.map((line, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity but their place
          <span key={n} className="block min-h-5">
            {firstLine !== undefined && (
              <span
                className="mr-3 inline-block text-right text-fg-muted/60 select-none"
                style={{ width: `${width}ch` }}
              >
                {firstLine + n}
              </span>
            )}
            {line.map((token, t) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity but their place
              <span key={t} style={tokenStyle(token)}>
                {token.content}
              </span>
            ))}
          </span>
        ))}
      </code>
    </pre>
  )
}
