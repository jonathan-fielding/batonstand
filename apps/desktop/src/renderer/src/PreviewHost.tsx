import { previewPartition } from '@batonstand/protocol'
import { createElement, useEffect, useRef, useState } from 'react'
import {
  type PreviewElement,
  type PreviewTab,
  previewSites,
  previewViews,
  usePages,
  usePreviews,
} from './preview.ts'
import { useRepos } from './repositories.ts'
import { useWorkspaces } from './workspaces.ts'

/** What a `<webview>`'s events carry. */
interface PageEvent extends Event {
  url: string
  title: string
  isMainFrame: boolean
  errorCode: number
  errorDescription: string
  validatedURL: string
}

const OFF_SCREEN = { left: 0, top: 0, width: 1280, height: 800 }

/**
 * Hidden behind the app and see-through, yet still drawing, which `visibility` would stop: a
 * screenshot of a page that draws nothing never comes.
 */
const UNSEEN = 'pointer-events-none -z-10 opacity-0'

/** Chromium's codes for a load that was given up on, or that main stopped: nothing to report. */
const QUIET_FAILURES = new Set([-3, -20])

/**
 * One tab's page. It lies over the space its tab leaves for it, and stays loaded, unseen,
 * while something else is on screen.
 */
function Page({
  workspaceId,
  tab,
  sites,
}: {
  workspaceId: string
  tab: PreviewTab
  sites: string[]
}) {
  // Main must know what the page may be on before it loads.
  const [ready, setReady] = useState(false)
  const allowed = JSON.stringify(sites)
  useEffect(() => {
    let gone = false
    void window.api.preview.allow(workspaceId, JSON.parse(allowed)).then(() => {
      if (!gone) setReady(true)
    })
    return () => {
      gone = true
    }
  }, [workspaceId, allowed])

  const frame = usePages((s) => (s.frame?.tabId === tab.id ? s.frame : null))
  const failed = usePages((s) => s.pages[tab.id]?.error !== undefined)
  const drawn = usePages((s) => s.pages[tab.id]?.drawn ?? false)
  // Where it last was on screen, so that hiding it doesn't resize the page. One that has never
  // been on screen, which an agent asked for, gets an ordinary size.
  const last = useRef(frame)
  if (frame) last.current = frame

  const [element, setElement] = useState<PreviewElement | null>(null)
  const tabId = tab.id
  useEffect(() => {
    if (!element) return
    const view = { element, ready: false }
    previewViews.set(tabId, view)
    const { change } = usePages.getState()
    const remember = (to: { url?: string; title?: string }) => {
      // The empty page a new tab starts on isn't somewhere it has been.
      if (view.ready && element.getURL() === 'about:blank') return
      if (to.url !== 'about:blank') usePreviews.getState().change(workspaceId, tabId, to)
    }
    const history = () => {
      if (view.ready) change(tabId, { back: element.canGoBack(), forward: element.canGoForward() })
    }
    const events: Record<string, (event: PageEvent) => void> = {
      'dom-ready': () => {
        view.ready = true
        history()
      },
      'did-start-loading': () => change(tabId, { loading: true }),
      'did-stop-loading': () => {
        change(tabId, { loading: false })
        history()
      },
      'did-start-navigation': (event) => {
        if (event.isMainFrame) change(tabId, { error: undefined })
      },
      'did-navigate': (event) => {
        remember({ url: event.url })
        history()
      },
      'did-navigate-in-page': (event) => {
        if (event.isMainFrame) remember({ url: event.url })
        history()
      },
      'page-title-updated': (event) => remember({ title: event.title }),
      'render-process-gone': () => change(tabId, { error: 'the page stopped working' }),
      'did-fail-load': (event) => {
        if (!event.isMainFrame || QUIET_FAILURES.has(event.errorCode)) return
        remember({ url: event.validatedURL, title: '' })
        change(tabId, { error: event.errorDescription || `Error ${event.errorCode}` })
      },
    }
    const listeners = Object.entries(events).map(([name, listener]) => {
      element.addEventListener(name, listener as EventListener)
      return () => element.removeEventListener(name, listener as EventListener)
    })
    return () => {
      for (const remove of listeners) remove()
      previewViews.delete(tabId)
    }
  }, [element, tabId, workspaceId])

  const place = frame ?? last.current ?? OFF_SCREEN
  // Where it starts, from the first time it's drawn; after that the page is told where to go,
  // as setting this again reloads.
  const start = useRef<string>(null)
  if (!ready) return null
  const shown = frame !== null && !failed
  start.current ??= tab.url || 'about:blank'
  return (
    <div
      data-preview={tab.id}
      data-shown={shown}
      inert={!shown}
      className={`fixed flex bg-white ${shown ? 'z-1' : drawn ? UNSEEN : 'invisible'}`}
      style={{ left: place.left, top: place.top, width: place.width, height: place.height }}
    >
      {createElement('webview', {
        ref: setElement,
        partition: previewPartition(workspaceId),
        // Windows it opens become tabs (main's preview.ts).
        allowpopups: 'true',
        src: start.current,
        className: 'flex-1',
      })}
    </div>
  )
}

/**
 * Every loaded preview page, above whatever page of the app is on screen, so that leaving a tab
 * or a workspace doesn't reload it. Menus and dialogs sit above these.
 */
export function PreviewHost() {
  const tabs = usePreviews((s) => s.tabs)
  const loaded = usePages((s) => s.pages)
  const workspaces = useWorkspaces()
  const repos = useRepos()

  // Dragging a panel's edge across a page mustn't hand the pointer to the page.
  useEffect(() => {
    const root = document.documentElement
    const down = (event: PointerEvent) => {
      if ((event.target as Element).closest?.('[role="separator"]')) root.dataset.resizing = ''
    }
    const up = () => delete root.dataset.resizing
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [])

  // An archived workspace has no preview; its tabs come back with it.
  return Object.entries(tabs).flatMap(([workspaceId, list]) => {
    const workspace = workspaces.data?.find((w) => w.id === workspaceId)
    if (!workspace) return []
    const sites = previewSites(
      workspace,
      repos.data?.find((r) => r.id === workspace.repoId),
    )
    return list
      .filter((tab) => loaded[tab.id])
      .map((tab) => <Page key={tab.id} workspaceId={workspaceId} tab={tab} sites={sites} />)
  })
}
