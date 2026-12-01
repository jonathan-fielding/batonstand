import {
  isLocalHost,
  MAX_PREVIEW_TABS,
  previewAddress,
  previewAllows,
  type Repo,
  type Workspace,
} from '@batonstand/protocol'
import {
  ArrowLeft,
  ArrowRight,
  Eraser,
  ExternalLink,
  Plus,
  RotateCw,
  SquareCode,
  X,
} from 'lucide-react'
import { type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import {
  goTo,
  type PreviewTab,
  previewSites,
  previewViews,
  usePages,
  usePreviews,
  usePreviewTabs,
} from './preview.ts'
import { useRepos, useUpdateRepository } from './repositories.ts'
import { localUrl, useLocalPorts } from './terminals.ts'
import { BUTTON } from './ui.tsx'

function Tool({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded p-1.5 text-fg-muted hover:bg-fg/10 hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  )
}

const ICON = 'size-4'

/** Leaves a space for a tab's page, and says where it is. */
function Frame({ tabId }: { tabId: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const { left, top, width, height } = element.getBoundingClientRect()
      const frame = usePages.getState().frame
      if (
        frame?.tabId !== tabId ||
        frame.left !== left ||
        frame.top !== top ||
        frame.width !== width ||
        frame.height !== height
      ) {
        usePages.setState({ frame: { tabId, left, top, width, height } })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    // It moves when something above or beside it grows, which resizes it too.
    observer.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      usePages.setState({ frame: null })
    }
  }, [tabId])
  return <div ref={ref} data-testid="preview-frame" className="absolute inset-0" />
}

/** A workspace's preview: the address bar, and the page of the tab on screen. */
export function PreviewView({
  workspace,
  repo,
  tab,
}: {
  workspace: Workspace
  repo: Repo | undefined
  tab: PreviewTab
}) {
  const sites = previewSites(workspace, repo)
  const page = usePages((s) => s.pages[tab.id])
  const notice = usePages((s) => s.notices[workspace.id])
  const { load, tell } = usePages.getState()
  const allowed = tab.url !== '' && previewAllows(tab.url, sites)
  useEffect(() => {
    if (allowed) load(tab.id)
  }, [allowed, tab.id, load])

  /** What's typed, until it's sent or another page comes. */
  const [typed, setTyped] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page or tab clears it
  useEffect(() => setTyped(null), [tab.id, tab.url])
  const [problem, setProblem] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const empty = tab.url === ''
  const parsed = URL.parse(tab.url)
  // The window hands the browser https anywhere, and plain http only on this Mac.
  const forBrowser =
    parsed?.protocol === 'https:' || (parsed !== null && isLocalHost(parsed.hostname))
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new tab takes the keyboard
  useEffect(() => {
    if (empty) input.current?.focus()
  }, [empty, tab.id])

  /** Goes there in this tab, or hands it to the browser if the preview may not show it. */
  function visit(url: string) {
    setProblem(null)
    tell(workspace.id, null)
    // Where the user sends it, it goes: an agent's hold on the page ends.
    window.api.preview.release(workspace.id)
    if (previewAllows(url, sites)) return goTo(workspace.id, tab.id, url)
    // The window's links open in the default browser: https anywhere, http only on this Mac.
    const opened = url.startsWith('https:')
    if (opened) window.open(url)
    tell(workspace.id, { url, opened })
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const url = previewAddress(typed ?? tab.url)
    if (!url) return setProblem('That isn’t a web address or a port.')
    setTyped(null)
    input.current?.blur()
    visit(url)
  }

  const update = useUpdateRepository()
  const repos = useRepos()
  /** Adds a site to the repository's preview URLs, then goes there. */
  async function listAndVisit(url: string) {
    const current = repos.data?.find((r) => r.id === workspace.repoId)
    if (!current) return
    const previewUrls = [...current.previewUrls, new URL(url).origin]
    const saved = await update.mutateAsync({ id: current.id, previewUrls }).catch(() => undefined)
    if (!saved) return
    await window.api.preview.allow(workspace.id, previewSites(workspace, saved))
    tell(workspace.id, null)
    goTo(workspace.id, tab.id, url)
  }

  const view = () => previewViews.get(tab.id)
  const [clearing, setClearing] = useState(false)
  const tabs = usePreviewTabs(workspace.id)
  // With every tab taken, only an unused one is left to go to.
  const full = tabs.length >= MAX_PREVIEW_TABS && tabs.every((t) => t.url)
  const ports = useLocalPorts(workspace.id, empty)

  return (
    <section aria-label="Preview" className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-1">
        <Tool label="Back" disabled={!page?.back} onClick={() => view()?.element.goBack()}>
          <ArrowLeft className={ICON} aria-hidden />
        </Tool>
        <Tool label="Forward" disabled={!page?.forward} onClick={() => view()?.element.goForward()}>
          <ArrowRight className={ICON} aria-hidden />
        </Tool>
        {page?.loading ? (
          <Tool label="Stop loading" onClick={() => view()?.element.stop()}>
            <X className={ICON} aria-hidden />
          </Tool>
        ) : (
          <Tool
            label="Reload page"
            disabled={!allowed}
            // A page that failed is asked for again; reloading would show the failure.
            onClick={() =>
              page?.error ? goTo(workspace.id, tab.id, tab.url) : view()?.element.reload()
            }
          >
            <RotateCw className={ICON} aria-hidden />
          </Tool>
        )}
        <form onSubmit={submit} className="min-w-0 flex-1">
          <input
            ref={input}
            aria-label="Address"
            value={typed ?? tab.url}
            spellCheck={false}
            autoCapitalize="off"
            placeholder={`An address, or a port such as ${workspace.port ?? 3000}`}
            onChange={(event) => setTyped(event.target.value)}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              setTyped(null)
              setProblem(null)
              event.currentTarget.blur()
            }}
            className="w-full rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text"
          />
        </form>
        <Tool label="Open in browser" disabled={!forBrowser} onClick={() => window.open(tab.url)}>
          <ExternalLink className={ICON} aria-hidden />
        </Tool>
        <Tool
          label="Developer tools"
          disabled={!allowed}
          onClick={() => view()?.element.openDevTools()}
        >
          <SquareCode className={ICON} aria-hidden />
        </Tool>
        <Tool label="Clear preview data" onClick={() => setClearing(true)}>
          <Eraser className={ICON} aria-hidden />
        </Tool>
        <Tool
          label="New preview tab"
          disabled={full}
          onClick={() => usePreviews.getState().add(workspace.id)}
        >
          <Plus className={ICON} aria-hidden />
        </Tool>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {notice && (
        <div role="status" className="flex items-center gap-2 text-sm text-fg-muted">
          <p className="min-w-0 truncate" title={notice.url}>
            {notice.opened
              ? `${URL.parse(notice.url)?.host} opened in your browser.`
              : notice.held
                ? `Claude’s page tried to open ${URL.parse(notice.url)?.host || notice.url}. It wasn’t opened.`
                : `${URL.parse(notice.url)?.host || notice.url} can’t be opened from here.`}
          </p>
          {notice.held && /^https?:/.test(notice.url) && (
            <button
              type="button"
              className={`shrink-0 ${BUTTON}`}
              onClick={() => visit(notice.url)}
            >
              Open it
            </button>
          )}
          {!notice.held && /^https?:/.test(notice.url) && (
            <button
              type="button"
              className={`shrink-0 ${BUTTON}`}
              disabled={update.isPending}
              title="Adds it to the repository’s preview URLs"
              onClick={() => void listAndVisit(notice.url)}
            >
              Always open it here
            </button>
          )}
          <Tool label="Dismiss" onClick={() => tell(workspace.id, null)}>
            <X className="size-3.5" aria-hidden />
          </Tool>
        </div>
      )}
      {update.error && (
        <p role="alert" className="text-sm text-danger">
          {update.error.message}
        </p>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border border-border">
        {allowed && !page?.error ? (
          <Frame tabId={tab.id} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center text-sm text-fg-muted">
            {page?.error ? (
              <>
                <p role="alert">
                  Couldn’t load {tab.url}: {page.error}
                </p>
                <button type="button" className={BUTTON} onClick={() => visit(tab.url)}>
                  Try again
                </button>
              </>
            ) : !empty ? (
              <>
                <p>{tab.url} isn’t on this Mac or one of the repository’s preview URLs.</p>
                <button type="button" className={BUTTON} onClick={() => void listAndVisit(tab.url)}>
                  Always open it here
                </button>
              </>
            ) : (
              <>
                <p>
                  Pages on this Mac open here, and sites in the repository’s preview URLs. Other
                  addresses open in your browser.
                </p>
                {[...sites, ...ports.map((port) => `${localUrl(port)}/`)].map((url) => (
                  <button
                    key={url}
                    type="button"
                    className={`max-w-full truncate ${BUTTON}`}
                    onClick={() => visit(previewAddress(url) ?? url)}
                  >
                    {url}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>
      {clearing && (
        <ConfirmDialog
          title="Clear preview data?"
          confirmLabel="Clear"
          cautious
          onCancel={() => setClearing(false)}
          onConfirm={() => {
            setClearing(false)
            void window.api.preview.clearData(workspace.id).then(() => view()?.element.reload())
          }}
        >
          <p>
            Removes the cookies, storage and cache of this workspace’s preview, which signs you out
            of the pages in it.
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}
