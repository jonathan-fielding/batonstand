import { EXTENSION_SCHEME, type ExtensionInfo } from '@batonstand/protocol'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { ExtensionBoard } from './ExtensionBoard.tsx'
import { onPageMessage, splitPageId, useExtensionActions, useExtensions } from './extensions.ts'
import { BUTTON, PAGE_TITLE } from './ui.tsx'

/** The theme as it's applied now, for a page to wear too. */
function appliedTheme() {
  const root = document.documentElement
  const variables = Object.fromEntries(
    [...root.style]
      .filter((name) => name.startsWith('--baton-'))
      .map((name) => [name, root.style.getPropertyValue(name)]),
  )
  return { variables, appearance: root.dataset.appearance }
}

/** What a page says through the bridge. It's an extension's code, so nothing is taken on trust. */
interface FromPage {
  source: 'batonstand-page'
  type?: unknown
  id?: unknown
  message?: unknown
}
const fromPage = (data: unknown): data is FromPage =>
  typeof data === 'object' && data !== null && (data as FromPage).source === 'batonstand-page'

/**
 * An extension's page, in a sandboxed frame with an origin of its own. It reaches only its own
 * extension, through this window: what the frame says is taken for that extension's alone.
 */
function Frame({
  extension,
  page,
  title,
}: {
  extension: ExtensionInfo
  page: string
  title: string
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const { name } = extension
  // Listening before the frame can have loaded.
  useLayoutEffect(() => {
    const frame = ref.current
    let shown = true
    const post = (message: Record<string, unknown>) => {
      if (shown) frame?.contentWindow?.postMessage({ source: 'batonstand', ...message }, '*')
    }
    const theme = () => post({ type: 'theme', ...appliedTheme() })
    const received = ({ source, data }: MessageEvent) => {
      if (!frame || source !== frame.contentWindow || !fromPage(data)) return
      if (data.type === 'ready') theme()
      if (data.type !== 'request') return
      const { id } = data
      const reply = (answer: Record<string, unknown>) => post({ type: 'reply', id, ...answer })
      let message: unknown
      try {
        message = JSON.parse(JSON.stringify(data.message ?? null))
      } catch {
        reply({ error: 'Only JSON values can be sent.' })
        return
      }
      void window.api
        .invoke('extensions.pageRequest', { name, page, message: message as never })
        .then((result) =>
          reply(result.ok ? { reply: result.value.reply } : { error: result.error.message }),
        )
    }
    window.addEventListener('message', received)
    const watcher = new MutationObserver(theme)
    watcher.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-appearance', 'data-theme'],
    })
    const stop = onPageMessage((from, to, message) => {
      if (from === name && to === page) post({ type: 'message', message })
    })
    return () => {
      shown = false
      window.removeEventListener('message', received)
      watcher.disconnect()
      stop()
    }
  }, [name, page])
  return (
    <iframe
      ref={ref}
      data-testid="extension-frame"
      title={title}
      src={`${EXTENSION_SCHEME}://${extension.id}/index.html?page=${encodeURIComponent(page)}`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="min-h-0 w-full flex-1 border-0 bg-bg"
    />
  )
}

/** The main area when one of an extension's pages is selected: its own, or a board. */
export function ExtensionPageView({ id }: { id: string }) {
  const { name, page: pageId } = splitPageId(id)
  const list = useExtensions()
  const { restart } = useExtensionActions()
  const extension = list.data?.find((one) => one.name === name)
  const page = extension?.pages.find((one) => one.id === pageId)
  const version = page && extension?.version
  // Starts the extension; a failure shows on it.
  useEffect(() => {
    if (version) void window.api.invoke('extensions.openPage', { name, page: pageId })
  }, [name, pageId, version])

  if (!list.data) return null
  if (!extension || !page) {
    return (
      <p className="m-auto max-w-md px-6 text-center text-sm text-fg-muted">
        This page isn’t available: its extension may be turned off or removed.
      </p>
    )
  }
  return (
    <section aria-label={page.title} className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-baseline gap-3 border-b border-border px-6 pb-3">
        <h1 className={PAGE_TITLE}>{page.title}</h1>
        <span className="truncate text-xs text-fg-muted">from {name}</span>
      </header>
      {extension.status === 'failed' ? (
        <div role="alert" className="m-auto flex max-w-md flex-col items-center gap-3 px-6">
          <p className="text-center text-sm text-danger select-text">
            {name} isn’t working. {extension.error}
          </p>
          <button
            type="button"
            disabled={restart.isPending}
            onClick={() => restart.mutate(name)}
            className={BUTTON}
          >
            Restart
          </button>
        </div>
      ) : page.board ? (
        <ExtensionBoard
          key={`${extension.id}/${page.id}`}
          name={name}
          page={page.id}
          version={extension.version}
        />
      ) : (
        <Frame
          key={`${extension.id}/${extension.version}/${page.id}`}
          extension={extension}
          page={page.id}
          title={page.title}
        />
      )}
    </section>
  )
}
