import { setTimeout as delay } from 'node:timers/promises'
import {
  type BrowserAction,
  type HostCallInput,
  type HostCallOutput,
  PreviewReply,
  type PreviewRequest,
  siteElsewhere,
} from '@batonstand/protocol'
import { type BrowserWindow, type WebContents, webContents } from 'electron'
import { IpcChannel } from '../shared/ipc-channels.ts'
import { allowPreview, guestState, holdNextGuests, previewWorkspace } from './preview.ts'

/**
 * Drives a workspace's preview for its agent: the window knows the tabs, and
 * their pages are read and used here, through Chromium's DevTools protocol, attached only for
 * as long as a call takes. While the agent has a page, it's held to this Mac and the sites the
 * user has said yes to (preview.ts); what the backend decides is whether a call happens at all.
 */

type Input = HostCallInput<'preview.agent'>
type Output = HostCallOutput<'preview.agent'>
type Operation = Input['operation']
type Json = Output['result']
type Tab = PreviewReply['tabs'][number]

const WINDOW_TIMEOUT = 10_000
const LOAD_TIMEOUT = 15_000
/** Longer than any call should take, with the longest wait an agent may ask for. */
const CALL_TIMEOUT = 60_000
const MAX_OUTLINE = 40_000
const MAX_TEXT = 20_000
const MAX_SHOT_WIDTH = 1280
const MAX_SHOT_HEIGHT = 4000

/** The window's answers still awaited. */
const asked = new Map<number, (reply: unknown) => void>()
let asks = 0

/** The window answered one of `ask`'s questions. */
export function windowReplied(id: unknown, reply: unknown): void {
  if (typeof id !== 'number') return
  asked.get(id)?.(reply)
  asked.delete(id)
}

async function ask(window: BrowserWindow | undefined, request: PreviewRequest) {
  if (!window || window.isDestroyed()) {
    throw new Error('Batonstand’s window is closed, so there’s no preview to use.')
  }
  const id = asks++
  const waiting = new Promise<unknown>((resolve, reject) => {
    asked.set(id, resolve)
    setTimeout(() => {
      if (asked.delete(id)) reject(new Error('The window didn’t answer.'))
    }, WINDOW_TIMEOUT)
  })
  window.webContents.send(IpcChannel.previewRequest, id, request)
  const reply = PreviewReply.parse(await waiting)
  if (reply.error) throw new Error(reply.error)
  return reply
}

/** Waits for a page that's loading, and a moment more for what it does then. */
async function settle(guest: WebContents, timeout = LOAD_TIMEOUT): Promise<void> {
  await delay(100)
  const end = Date.now() + timeout
  while (!guest.isDestroyed() && guest.isLoading() && Date.now() < end) await delay(50)
  await delay(100)
}

type Send = <T = Record<string, never>>(method: string, params?: object) => Promise<T>

/**
 * Runs `use` with the DevTools protocol attached to a page. Dialogs the page opens meanwhile
 * are dismissed, and file choosers don't open: both would wait on the user.
 */
async function withDevTools<T>(
  guest: WebContents,
  use: (send: Send, dialogs: string[]) => Promise<T>,
): Promise<T> {
  const protocol = guest.debugger
  protocol.attach('1.3')
  const send: Send = (method, params) => protocol.sendCommand(method, params)
  const dialogs: string[] = []
  const onMessage = (_event: unknown, method: string, params: { message?: string }) => {
    if (method !== 'Page.javascriptDialogOpening') return
    dialogs.push(String(params.message).slice(0, 500))
    void send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
  }
  protocol.on('message', onMessage)
  try {
    await send('Page.enable')
    await send('Page.setInterceptFileChooserDialog', { enabled: true })
    // A page that isn't on screen takes typing only if it's told to behave as if focused.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await send('DOM.getDocument', { depth: 0 })
    return await use(send, dialogs)
  } finally {
    protocol.off('message', onMessage)
    if (protocol.isAttached()) protocol.detach()
  }
}

async function evaluate(send: Send, expression: string) {
  return send<{
    result: { value?: unknown; description?: string; unserializableValue?: string }
    exceptionDetails?: { text: string; exception?: { description?: string; value?: unknown } }
  }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
    replMode: true,
    timeout: 10_000,
  })
}

const cut = (text: string, most: number) => ({
  text: text.slice(0, most),
  truncated: text.length > most,
})

interface AxNode {
  nodeId: string
  ignored: boolean
  role?: { value?: string }
  name?: { value?: string }
  value?: { value?: unknown }
  properties?: { name: string; value: { value?: unknown } }[]
  parentId?: string
  childIds?: string[]
  backendDOMNodeId?: number
}

/** Roles that only group others, left out unless they're named. */
const PLAIN = new Set(['generic', 'none', 'InlineTextBox', 'LineBreak'])
const STATES = ['checked', 'disabled', 'expanded', 'focused', 'selected', 'required', 'level']

/**
 * The page's accessibility tree as an indented outline, each element with a ref an action can
 * name. A ref keeps naming its element until the page is left.
 */
async function outline(guest: WebContents, send: Send) {
  const { nodes } = await send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree')
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const state = guestState(guest)
  const lines: string[] = []
  let length = 0
  const walk = (node: AxNode, depth: number, parentName: string) => {
    if (length > MAX_OUTLINE) return
    const role = node.role?.value ?? ''
    const name = String(node.name?.value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const text = role === 'StaticText'
    const shown =
      !node.ignored &&
      role !== 'RootWebArea' &&
      !(PLAIN.has(role) && !name) &&
      role !== 'InlineTextBox' &&
      !(text && (!name || name === parentName))
    if (shown) {
      let line = `${'  '.repeat(depth)}- ${text ? 'text' : role}`
      if (name) line += ` ${JSON.stringify(name.slice(0, 200))}`
      if (!text && node.backendDOMNodeId !== undefined) {
        let ref = state.refs.get(node.backendDOMNodeId)
        if (!ref) {
          ref = `ref_${++state.lastRef}`
          state.refs.set(node.backendDOMNodeId, ref)
        }
        line += ` [${ref}]`
      }
      const value = node.value?.value
      if (value !== undefined && value !== '') {
        line += ` value=${JSON.stringify(String(value).slice(0, 200))}`
      }
      for (const { name: property, value: set } of node.properties ?? []) {
        if (!STATES.includes(property) || set.value === false || set.value === 'false') continue
        line +=
          set.value === true || set.value === 'true' ? ` ${property}` : ` ${property}=${set.value}`
      }
      lines.push(line)
      length += line.length + 1
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id)
      if (child) walk(child, shown ? depth + 1 : depth, shown ? name : parentName)
    }
  }
  const root = nodes.find((node) => node.parentId === undefined)
  if (root) walk(root, 0, '')
  return cut(lines.join('\n'), MAX_OUTLINE)
}

async function screenshot(send: Send, fullPage = false): Promise<string> {
  const metrics = await send<{
    cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
    cssContentSize: { width: number; height: number }
  }>('Page.getLayoutMetrics')
  const view = metrics.cssVisualViewport
  const clip = fullPage
    ? {
        x: 0,
        y: 0,
        width: metrics.cssContentSize.width,
        height: Math.min(metrics.cssContentSize.height, MAX_SHOT_HEIGHT),
      }
    : { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight }
  const ratio = Number((await evaluate(send, 'devicePixelRatio')).result.value) || 1
  // One picture pixel for each CSS pixel, so that points in it are points in the page.
  const scale = Math.min(1, MAX_SHOT_WIDTH / clip.width) / ratio
  const { data } = await send<{ data: string }>('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 70,
    clip: { ...clip, scale },
    captureBeyondViewport: fullPage,
  })
  return data
}

const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
const KEYS: Record<string, { code: number; text?: string }> = {
  Enter: { code: 13, text: '\r' },
  Tab: { code: 9 },
  Escape: { code: 27 },
  Backspace: { code: 8 },
  Delete: { code: 46 },
  Space: { code: 32, text: ' ' },
  ArrowLeft: { code: 37 },
  ArrowUp: { code: 38 },
  ArrowRight: { code: 39 },
  ArrowDown: { code: 40 },
  Home: { code: 36 },
  End: { code: 35 },
  PageUp: { code: 33 },
  PageDown: { code: 34 },
}

async function press(send: Send, combination: string): Promise<void> {
  const parts = combination.split('+')
  const key = parts.pop() ?? ''
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIERS[part]
    if (!bit) throw new Error(`${part} isn’t a modifier: Alt, Control, Meta or Shift.`)
    modifiers |= bit
  }
  const selectAll = modifiers & 6 && key.toLowerCase() === 'a'
  // Others could reach the browser itself, or the clipboard.
  if (modifiers & 6 && !selectAll) {
    throw new Error('Shortcuts with Meta or Control aren’t offered, except to select all (a).')
  }
  const named = KEYS[key]
  if (!named && [...key].length !== 1) throw new Error(`${key} isn’t a key this can press.`)
  const code = named?.code ?? key.toUpperCase().charCodeAt(0)
  const text = modifiers & 6 ? undefined : (named?.text ?? (named ? undefined : key))
  const event = {
    key: key === 'Space' ? ' ' : key,
    modifiers,
    windowsVirtualKeyCode: code,
    ...(selectAll && { commands: ['selectAll'] }),
  }
  await send('Input.dispatchKeyEvent', {
    ...event,
    type: text ? 'keyDown' : 'rawKeyDown',
    ...(text && { text }),
  })
  await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
}

/** The DOM node a ref names, if it still does. */
function nodeOf(guest: WebContents, ref: string): number {
  for (const [node, name] of guestState(guest).refs) if (name === ref) return node
  throw new Error(`${ref} isn’t on this page. Take a new snapshot.`)
}

/** Calls a function with the element a ref names as `this`. */
async function onElement<T>(
  guest: WebContents,
  send: Send,
  ref: string,
  body: string,
  ...args: unknown[]
): Promise<T> {
  const { object } = await send<{ object: { objectId: string } }>('DOM.resolveNode', {
    backendNodeId: nodeOf(guest, ref),
  }).catch(() => {
    throw new Error(`${ref} isn’t on this page any more. Take a new snapshot.`)
  })
  const { result, exceptionDetails } = await send<{
    result: { value: T }
    exceptionDetails?: unknown
  }>('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: body,
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
  })
  if (exceptionDetails) throw new Error(`Couldn’t use ${ref}.`)
  return result.value
}

/** Whether an element, or the one its label is for, chooses files. */
const CHOOSES_FILES = `function () {
  const element = this && (this.nodeType === 1 ? this : this.parentElement)
  const target = element?.closest('input, label')
  const input = target?.tagName === 'LABEL' ? target.control : target
  return input?.type === 'file'
}`
const NO_FILES = 'That chooses a file, which isn’t offered. Ask the user to do it.'

/**
 * Typing, done in the page: Chromium's own input only reaches a page with the keyboard, which
 * one the user isn't looking at doesn't have.
 */
const INSERT = `function (text) {
  return text
    ? document.execCommand('insertText', false, text)
    : document.execCommand('delete')
}`
/** Replaces what an element holds. */
const TYPE = `function (text) {
  this.focus()
  if (typeof this.select === 'function') this.select()
  else if (this.isContentEditable) getSelection().selectAllChildren(this)
  else return false
  return (${INSERT})(text)
}`

/** Where in the page an action is aimed: its element's middle, or its point. */
async function aim(guest: WebContents, send: Send, { ref, x, y }: BrowserAction) {
  if (ref) {
    const backendNodeId = nodeOf(guest, ref)
    await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {})
    const quads = await send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId })
      .then((found) => found.quads)
      .catch(() => [])
    const quad = quads[0]
    if (!quad) throw new Error(`${ref} isn’t visible. Take a new snapshot.`)
    const middle = (at: number) =>
      ((quad[at] ?? 0) + (quad[at + 2] ?? 0) + (quad[at + 4] ?? 0) + (quad[at + 6] ?? 0)) / 4
    return { x: middle(0), y: middle(1) }
  }
  if (x === undefined || y === undefined) throw new Error('Give a ref, or x and y.')
  return { x, y }
}

async function perform(guest: WebContents, send: Send, action: BrowserAction): Promise<void> {
  const { ref, text, key, value } = action
  const mouse = (type: string, point: { x: number; y: number }, more?: object) =>
    send('Input.dispatchMouseEvent', { type, ...point, ...more })
  switch (action.action) {
    case 'click':
    case 'hover': {
      const point = await aim(guest, send, action)
      if (action.action === 'click') {
        const files = ref
          ? await onElement<boolean>(guest, send, ref, CHOOSES_FILES)
          : (
              await evaluate(
                send,
                `(${CHOOSES_FILES}).call(document.elementFromPoint(${point.x}, ${point.y}))`,
              )
            ).result.value
        if (files) throw new Error(NO_FILES)
      }
      await mouse('mouseMoved', point)
      if (action.action === 'hover') return
      await mouse('mousePressed', point, { button: 'left', clickCount: 1 })
      await mouse('mouseReleased', point, { button: 'left', clickCount: 1 })
      return
    }
    case 'type': {
      if (text === undefined) throw new Error('Give the text to type.')
      if (ref) {
        if (await onElement<boolean>(guest, send, ref, CHOOSES_FILES)) throw new Error(NO_FILES)
        // What's there is replaced.
        const typed = await onElement<boolean>(guest, send, ref, TYPE, text)
        if (!typed) throw new Error(`${ref} isn’t something that can be typed into.`)
        return
      }
      const typed = await evaluate(send, `(${INSERT})(${JSON.stringify(text)})`)
      if (typed.result.value !== true) {
        throw new Error('Nothing on the page is ready for typing. Give a ref.')
      }
      return
    }
    case 'press':
      if (!key) throw new Error('Give the key to press.')
      if (ref) await send('DOM.focus', { backendNodeId: nodeOf(guest, ref) })
      return press(send, key)
    case 'select': {
      if (!ref || value === undefined) throw new Error('Give the list’s ref and the value.')
      const chosen = await onElement<boolean>(
        guest,
        send,
        ref,
        `function (wanted) {
          if (this.tagName !== 'SELECT') return false
          const option = [...this.options].find(
            (o) => o.value === wanted || o.label === wanted || o.text.trim() === wanted)
          if (!option) return false
          option.selected = true
          this.dispatchEvent(new Event('input', { bubbles: true }))
          this.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        }`,
        value,
      )
      if (!chosen) throw new Error(`${ref} isn’t a list with the option ${value}.`)
      return
    }
    case 'scroll': {
      if (ref) {
        await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: nodeOf(guest, ref) })
        return
      }
      const by = Number(value ?? 600)
      if (!Number.isFinite(by)) throw new Error('Give the pixels to scroll, as a number.')
      await evaluate(send, `scrollBy(0, ${by})`)
    }
  }
}

export function createPreviewAgent(window: () => BrowserWindow | undefined) {
  /** One call at a time in each workspace. */
  const queues = new Map<string, Promise<unknown>>()

  async function tabs(workspaceId: string): Promise<Tab[]> {
    return (await ask(window(), { kind: 'tabs', workspaceId })).tabs
  }

  function chosen(list: Tab[], tabId: string | undefined): Tab | undefined {
    if (tabId === undefined) return list.find((t) => t.active) ?? list[0]
    const tab = list.find((t) => t.tabId === tabId)
    if (!tab) throw new Error(`There’s no preview tab ${tabId}. See browser_tabs.`)
    return tab
  }

  /** A tab's page, loaded if it wasn't, and held to what this call may use. */
  async function pageOf(workspaceId: string, tabId: string | undefined, permitted: string[]) {
    // Held from its first moment, if the page is only now being loaded.
    const release = holdNextGuests(workspaceId, permitted)
    try {
      const reply = await ask(window(), { kind: 'load', workspaceId, tabId })
      const guest = reply.webContentsId ? webContents.fromId(reply.webContentsId) : undefined
      // The window says which; that it's this workspace's preview is checked here.
      if (!guest || !reply.tabId || previewWorkspace(guest) !== workspaceId) {
        throw new Error('The preview’s page didn’t load.')
      }
      guestState(guest).hold(permitted)
      return { guest, tabId: reply.tabId }
    } finally {
      release()
    }
  }

  const where = (guest: WebContents, tabId: string) => ({
    tabId,
    url: guest.getURL(),
    title: guest.getTitle(),
  })

  /** Reading or using a page that has moved somewhere this call may not. */
  function mayUse(guest: WebContents, permitted: string[]): void {
    const site = siteElsewhere(guest.getURL())
    if (site && !permitted.includes(site)) {
      throw new Error(`The page is now on ${site}, which this call may not use. Call it again.`)
    }
  }

  /** Takes a page somewhere, and says where it ended up. */
  async function go(guest: WebContents, tabId: string, move: () => void | Promise<void>) {
    const state = guestState(guest)
    state.blocked.length = 0
    let failure: Error | undefined
    await Promise.resolve(move()).catch((error: Error) => {
      failure = error
    })
    await settle(guest)
    const blocked = state.blocked[0]
    if (blocked) {
      throw new Error(
        `That led to ${blocked}, which wasn’t opened. If it’s one of the preview URLs, ask for it by its address.`,
      )
    }
    // An address that only changes the part after # fails to "load" without having failed.
    if (failure && !failure.message.includes('ERR_ABORTED')) {
      throw new Error(`Couldn’t load the page: ${failure.message}`)
    }
    return where(guest, tabId)
  }

  async function handle(
    workspaceId: string,
    permitted: string[],
    operation: Operation,
  ): Promise<{ result: unknown; screenshot?: string }> {
    switch (operation.kind) {
      case 'tabs':
        return {
          result: (await tabs(workspaceId)).map(({ webContentsId: _, ...tab }) => tab),
        }
      case 'where': {
        const tab = chosen(await tabs(workspaceId), operation.tabId)
        if (operation.action !== 'back' && operation.action !== 'forward') {
          return { result: { url: tab?.url ?? '' } }
        }
        const guest = tab?.webContentsId ? webContents.fromId(tab.webContentsId) : undefined
        const history = guest?.navigationHistory
        const step = operation.action === 'back' ? -1 : 1
        const index = (history?.getActiveIndex() ?? 0) + step
        const url =
          history && index >= 0 && index < history.length()
            ? history.getEntryAtIndex(index).url
            : undefined
        if (!url || url === 'about:blank') {
          throw new Error(`There’s nothing to go ${operation.action} to.`)
        }
        return { result: { url } }
      }
      case 'open': {
        const { tabId } = await ask(window(), {
          kind: 'open',
          workspaceId,
          newTab: operation.newTab ?? false,
        })
        const page = await pageOf(workspaceId, tabId, permitted)
        await settle(page.guest)
        return {
          result: await go(page.guest, page.tabId, () => page.guest.loadURL(operation.url)),
        }
      }
    }
    const { guest, tabId } = await pageOf(workspaceId, operation.tabId, permitted)
    const state = guestState(guest)
    state.busy = true
    try {
      await settle(guest)
      if (operation.kind === 'navigate') {
        const { url, action } = operation
        return {
          result: await go(guest, tabId, () => {
            if (url) return guest.loadURL(url)
            if (action === 'back') guest.navigationHistory.goBack()
            else if (action === 'forward') guest.navigationHistory.goForward()
            else guest.reload()
          }),
        }
      }
      mayUse(guest, permitted)
      return await withDevTools(guest, async (send, dialogs) => {
        const said = () => (dialogs.length ? { dialogsDismissed: [...dialogs] } : {})
        switch (operation.kind) {
          case 'snapshot': {
            const tree = await outline(guest, send)
            const body = await evaluate(send, 'document.body?.innerText ?? ""')
            const text = cut(String(body.result.value ?? ''), MAX_TEXT)
            return {
              result: {
                ...where(guest, tabId),
                outline: tree.text,
                outlineTruncated: tree.truncated,
                text: text.text,
                textTruncated: text.truncated,
                consoleMessages: state.console,
                failedRequests: state.failures,
                ...said(),
              },
              ...(operation.includeScreenshot && { screenshot: await screenshot(send) }),
            }
          }
          case 'screenshot':
            return {
              result: where(guest, tabId),
              screenshot: await screenshot(send, operation.fullPage),
            }
          case 'act': {
            state.blocked.length = 0
            const results: { summary: string; ok: boolean; error?: string }[] = []
            let failed = false
            for (const action of operation.actions) {
              const { summary } = action
              if (failed) {
                results.push({ summary, ok: false, error: 'Not run: an earlier action failed.' })
                continue
              }
              try {
                mayUse(guest, permitted)
                await perform(guest, send, action)
                await settle(guest)
                results.push({ summary, ok: true })
              } catch (error) {
                failed = true
                results.push({ summary, ok: false, error: (error as Error).message })
              }
            }
            return {
              result: {
                ...where(guest, tabId),
                results,
                ...(state.blocked.length && { notOpened: [...state.blocked] }),
                ...said(),
              },
            }
          }
          case 'wait': {
            const { text, selectorRef, timeoutMs = 5000 } = operation
            const started = Date.now()
            let found = false
            for (;;) {
              if (text !== undefined) {
                const seen = await evaluate(
                  send,
                  `document.body?.innerText.includes(${JSON.stringify(text)}) ?? false`,
                ).catch(() => undefined)
                found = seen?.result.value === true
              } else if (selectorRef !== undefined) {
                found = await aim(guest, send, { action: 'hover', ref: selectorRef, summary: '' })
                  .then(() => true)
                  .catch(() => false)
              }
              if (found || Date.now() - started >= timeoutMs) break
              await delay(200)
            }
            mayUse(guest, permitted)
            return { result: { tabId, found, elapsedMs: Date.now() - started } }
          }
          case 'evaluate': {
            const answer = await evaluate(send, operation.expression).catch((error: Error) => ({
              exceptionDetails: { text: error.message, exception: undefined },
              result: undefined,
            }))
            await settle(guest)
            const thrown = answer.exceptionDetails
            const value = answer.result
            const text = thrown
              ? (thrown.exception?.description ?? String(thrown.exception?.value ?? thrown.text))
              : (JSON.stringify(value?.value) ??
                value?.unserializableValue ??
                value?.description ??
                'undefined')
            return {
              result: {
                tabId,
                url: guest.getURL(),
                result: cut(text, MAX_TEXT).text,
                threw: Boolean(thrown),
                ...said(),
              },
            }
          }
        }
      })
    } finally {
      state.busy = false
    }
  }

  return {
    run({ workspaceId, sites, permitted, operation }: Input): Promise<Output> {
      allowPreview(workspaceId, sites)
      const before = queues.get(workspaceId) ?? Promise.resolve()
      const call = before
        .catch(() => {})
        .then(() => {
          let timer: NodeJS.Timeout | undefined
          return Promise.race([
            handle(workspaceId, permitted, operation),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('The preview took too long to answer.')),
                CALL_TIMEOUT,
              )
            }),
          ]).finally(() => clearTimeout(timer))
        })
      queues.set(workspaceId, call)
      return call as Promise<Output & { result: Json }>
    },
  }
}

export type PreviewAgent = ReturnType<typeof createPreviewAgent>
