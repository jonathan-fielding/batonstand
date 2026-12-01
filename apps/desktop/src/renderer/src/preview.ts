import {
  MAX_PREVIEW_TABS,
  type PreviewReply,
  type PreviewRequest,
  type Repo,
  type Workspace,
  withPort,
} from '@batonstand/protocol'
import { useEffect } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { useCenterTabs } from './diffs.ts'

/** The browser preview's tabs, and what their pages are doing. */

export interface PreviewTab {
  id: string
  /** Where the tab is; empty for one that hasn't been anywhere yet. */
  url: string
  title: string
}

const NO_TABS: PreviewTab[] = []

/** Each workspace's preview tabs, remembered between runs. */
export const usePreviews = create<{
  tabs: Record<string, PreviewTab[]>
  /** The tab on screen in each workspace's preview. */
  active: Record<string, string>
  /**
   * Shows a tab on `url`: one already there, an unused one, or a new one (the one on screen,
   * once there are too many).
   */
  open(workspaceId: string, url: string): string
  /** Shows a tab with nowhere to go yet, making one if there's room. */
  add(workspaceId: string): void
  /** The tab an agent is to open a page in: the one on screen, or a new one. */
  choose(workspaceId: string, newTab: boolean): string
  select(workspaceId: string, id: string): void
  /** Closes a tab; returns the one then on screen, if any is left. */
  close(workspaceId: string, id: string): string | undefined
  change(workspaceId: string, id: string, change: Partial<PreviewTab>): void
}>()(
  persist(
    (set, get) => {
      const put = (workspaceId: string, tabs: PreviewTab[], active: string) =>
        set((s) => ({
          tabs: { ...s.tabs, [workspaceId]: tabs },
          active: { ...s.active, [workspaceId]: active },
        }))
      const append = (workspaceId: string, url: string) => {
        const tab = { id: crypto.randomUUID(), url, title: '' }
        put(workspaceId, [...(get().tabs[workspaceId] ?? []), tab], tab.id)
        return tab.id
      }
      return {
        tabs: {},
        active: {},
        open(workspaceId, url) {
          const tabs = get().tabs[workspaceId] ?? []
          const shown = tabs.find((t) => t.id === get().active[workspaceId])
          const there = url ? tabs.find((t) => t.url === url) : tabs.find((t) => !t.url)
          if (there) {
            put(workspaceId, tabs, there.id)
            return there.id
          }
          const reused =
            shown && !shown.url ? shown : tabs.length >= MAX_PREVIEW_TABS ? shown : undefined
          if (!reused) return append(workspaceId, url)
          put(workspaceId, tabs, reused.id)
          goTo(workspaceId, reused.id, url)
          return reused.id
        },
        add(workspaceId) {
          const tabs = get().tabs[workspaceId] ?? []
          const unused = tabs.find((t) => !t.url)
          if (unused) put(workspaceId, tabs, unused.id)
          else if (tabs.length < MAX_PREVIEW_TABS) append(workspaceId, '')
        },
        choose(workspaceId, newTab) {
          const tabs = get().tabs[workspaceId] ?? []
          const shown = tabs.find((t) => t.id === get().active[workspaceId]) ?? tabs[0]
          if (shown && (!newTab || !shown.url || tabs.length >= MAX_PREVIEW_TABS)) {
            put(workspaceId, tabs, shown.id)
            return shown.id
          }
          return append(workspaceId, '')
        },
        select: (workspaceId, id) => set((s) => ({ active: { ...s.active, [workspaceId]: id } })),
        close(workspaceId, id) {
          const tabs = get().tabs[workspaceId] ?? []
          const at = tabs.findIndex((t) => t.id === id)
          const left = tabs.filter((t) => t.id !== id)
          const current = get().active[workspaceId]
          const next = current === id ? (left[at] ?? left[at - 1])?.id : current
          put(workspaceId, left, next ?? '')
          usePages.getState().forget(id)
          return next
        },
        change: (workspaceId, id, change) =>
          set((s) => ({
            tabs: {
              ...s.tabs,
              [workspaceId]: (s.tabs[workspaceId] ?? []).map((t) =>
                t.id === id ? { ...t, ...change } : t,
              ),
            },
          })),
      }
    },
    {
      name: 'preview-tabs',
      version: 1,
      storage: createJSONStorage(() => localStorage),
    },
  ),
)

export const usePreviewTabs = (workspaceId: string) =>
  usePreviews((s) => s.tabs[workspaceId] ?? NO_TABS)

/** What a tab says: the page's title, or where it is. */
export const previewLabel = (tab: PreviewTab) =>
  tab.title || URL.parse(tab.url)?.host || 'New preview'

/** The element showing a page: Electron's `<webview>`. */
export interface PreviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>
  getURL(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  openDevTools(): void
  getWebContentsId(): number
}

/** The pages that are loaded, by tab; `ready` ones can be told where to go. */
export const previewViews = new Map<string, { element: PreviewElement; ready: boolean }>()

export interface PageState {
  loading: boolean
  back: boolean
  forward: boolean
  /** Why the page didn't load. */
  error?: string
  /** An agent has used it, so it keeps drawing while it isn't on screen, for screenshots. */
  drawn?: boolean
}

/** Somewhere a page tried to go that the preview may not show. */
export interface Notice {
  url: string
  /** The browser was given it. */
  opened: boolean
  /** An agent had the page, so nothing was opened. */
  held?: boolean
}

/** What isn't remembered: each page's state, and where on screen the one shown goes. */
export const usePages = create<{
  /** A tab has an entry once it's been on screen; from then on its page stays loaded. */
  pages: Record<string, PageState>
  notices: Record<string, Notice>
  frame: { tabId: string; left: number; top: number; width: number; height: number } | null
  load(tabId: string): void
  change(tabId: string, change: Partial<PageState>): void
  forget(tabId: string): void
  tell(workspaceId: string, notice: Notice | null): void
}>()((set) => ({
  pages: {},
  notices: {},
  frame: null,
  load: (tabId) =>
    set((s) =>
      s.pages[tabId]
        ? s
        : { pages: { ...s.pages, [tabId]: { loading: false, back: false, forward: false } } },
    ),
  change: (tabId, change) =>
    set((s) => {
      const page = s.pages[tabId]
      return page ? { pages: { ...s.pages, [tabId]: { ...page, ...change } } } : s
    }),
  forget: (tabId) =>
    set((s) => {
      const { [tabId]: _, ...pages } = s.pages
      return { pages }
    }),
  tell: (workspaceId, notice) =>
    set((s) => {
      const { [workspaceId]: _, ...notices } = s.notices
      return { notices: notice ? { ...notices, [workspaceId]: notice } : notices }
    }),
}))

/** Takes a tab somewhere. Its page may not be loaded yet, or not ready to be told. */
export function goTo(workspaceId: string, tabId: string, url: string): void {
  usePreviews.getState().change(workspaceId, tabId, { url, title: '' })
  usePages.getState().change(tabId, { error: undefined })
  const view = previewViews.get(tabId)
  if (!view) return
  // A failure is reported by the page's events.
  if (view.ready) view.element.loadURL(url).catch(() => {})
  else view.element.setAttribute('src', url)
}

/** The sites besides this Mac that a workspace's preview may show, ready to open. */
export const previewSites = (workspace: Workspace, repo: Repo | undefined) =>
  (repo?.previewUrls ?? []).map((url) => withPort(url, workspace.port))

/** Shows a workspace's preview on `url`, or on a tab to say where. */
export function showPreview(workspaceId: string, url: string): void {
  usePreviews.getState().open(workspaceId, url)
  useCenterTabs.getState().show(workspaceId, 'preview')
}

/**
 * Open preview (⇧⌘B): the repository's first preview URL, else the first server running in the
 * workspace's terminals, else a tab to type an address into.
 */
export async function openDefaultPreview(workspace: Workspace, repo: Repo | undefined) {
  const [listed] = previewSites(workspace, repo)
  if (listed) return showPreview(workspace.id, listed)
  const result = await window.api.invoke('terminals.ports', { workspaceId: workspace.id })
  const port = result.ok ? result.value.ports[0] : undefined
  showPreview(workspace.id, port ? `http://localhost:${port}/` : '')
}

/** How long main waits for a page the agent asked to have loaded. */
const PAGE_TIMEOUT = 8000

/** A tab's page once it can be told where to go, loading it if it isn't. */
async function loadedPage(tabId: string): Promise<number> {
  usePages.getState().load(tabId)
  usePages.getState().change(tabId, { drawn: true })
  const end = Date.now() + PAGE_TIMEOUT
  for (;;) {
    const view = previewViews.get(tabId)
    if (view?.ready) return view.element.getWebContentsId()
    if (Date.now() > end) throw new Error('The preview’s page didn’t load.')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Main's questions about the tabs, asked for an agent. Nothing here changes what's on screen. */
async function answer(request: PreviewRequest): Promise<PreviewReply> {
  const { workspaceId } = request
  const list = () => {
    const { tabs, active } = usePreviews.getState()
    return (tabs[workspaceId] ?? []).map((tab) => {
      const view = previewViews.get(tab.id)
      return {
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
        active: tab.id === active[workspaceId],
        webContentsId: view?.ready ? view.element.getWebContentsId() : undefined,
      }
    })
  }
  if (request.kind === 'tabs') return { tabs: list() }
  if (request.kind === 'open') {
    const tabId = usePreviews.getState().choose(workspaceId, request.newTab)
    return { tabs: list(), tabId }
  }
  const tab = list().find((t) => (request.tabId ? t.tabId === request.tabId : t.active))
  if (!tab) return { tabs: list(), error: 'No preview tab is open. Use browser_open first.' }
  const webContentsId = await loadedPage(tab.tabId)
  return { tabs: list(), tabId: tab.tabId, webContentsId }
}

/** What previewed pages ask for: tabs, and word of what went to the browser instead. */
export function usePreviewEvents(): void {
  useEffect(() => window.api.preview.onRequest(answer), [])
  useEffect(
    () =>
      window.api.preview.onEvent(({ workspaceId, kind, url }) => {
        if (kind === 'new-tab') usePreviews.getState().open(workspaceId, url)
        else {
          const notice = { url, opened: kind === 'external', held: kind === 'held' }
          usePages.getState().tell(workspaceId, notice)
        }
      }),
    [],
  )
}
