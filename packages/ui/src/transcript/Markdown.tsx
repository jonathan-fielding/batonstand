import { createContext, memo, type ReactNode, useContext } from 'react'
import ReactMarkdown, { type Components, defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CodeBlock } from './CodeBlock.tsx'
import { languageFor } from './highlight.ts'

/**
 * Shows a picture a message names. The page can't load files or the web itself, so the app
 * reads it; without this, only its description is shown.
 */
export type RenderMarkdownImage = (src: string, alt: string) => ReactNode

const ImageContext = createContext<RenderMarkdownImage | null>(null)
export const MarkdownImages = ImageContext.Provider

function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const render = useContext(ImageContext)
  if (src.startsWith('data:image/')) return <img src={src} alt={alt} className="max-w-full" />
  if (render && src) return render(src, alt)
  return <span className="text-fg-muted">{alt || src}</span>
}

const components: Components = {
  img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : ''} alt={alt ?? ''} />,
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  h1: ({ children }) => <h1 className="mt-4 mb-2 text-lg font-semibold first:mt-0">{children}</h1>,
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 text-base font-semibold first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => <h3 className="mt-3 mb-1 font-semibold first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-3 mb-1 font-medium first:mt-0">{children}</h4>,
  ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border pl-3 text-fg-muted">{children}</blockquote>
  ),
  hr: () => <hr className="my-3 border-border" />,
  // Links open in the browser: the main process turns new-window requests into openExternal.
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-accent underline">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="border-collapse text-left text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-border px-2 py-1 font-medium">{children}</th>,
  td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const text = String(children ?? '')
    const fence = /language-([\w+-]+)/.exec(className ?? '')
    // Fenced blocks end with a newline; inline code doesn't.
    if (!fence && !text.includes('\n')) {
      return <code className="rounded bg-fg/10 px-1 py-0.5 font-mono text-[0.85em]">{text}</code>
    }
    return (
      <CodeBlock
        code={text.replace(/\n$/, '')}
        language={languageFor(fence?.[1])}
        className="my-2 rounded-md border border-border bg-fg/5 p-3"
      />
    )
  },
}

/** Pictures may also be named by a `file:` address, or a `data:` one. */
const urlTransform = (url: string, key: string) =>
  key === 'src' && /^(file:|data:image\/)/i.test(url) ? url : defaultUrlTransform(url)

/** Agent Markdown (GitHub-flavoured), with highlighted code blocks. Raw HTML isn't rendered. */
export const Markdown = memo(function Markdown({
  text,
  className = '',
}: {
  text: string
  className?: string
}) {
  return (
    <div className={`text-sm leading-6 break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={components}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
