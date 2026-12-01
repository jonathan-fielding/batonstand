import type { ApprovalNeeded, ServerTool, ToolAnswer } from '@batonstand/agent-claude'
import {
  type BrowserToolInput,
  type BrowserToolName,
  browserToolInputs,
  type HostCallOutput,
  type PreviewOperation,
  ProtocolError,
  previewAddress,
  previewAllows,
  SESSION_TOOLS_SERVER,
  siteElsewhere,
  withPort,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import type { HostClient } from '../host-client.ts'
import type { ToolCaller } from '../sessions/session-tools.ts'

/**
 * The browser tools. The page is main's to drive; what's decided here is
 * whether a call may happen: agents may use the preview (a setting), only where the preview
 * goes, and on a site that isn't this Mac only with the user's yes for that call. That's asked
 * before the tool runs, and checked again when it does, as the page may have moved since.
 */

/** Calls that change nothing, which Claude may make alongside others. */
const READS: ReadonlySet<BrowserToolName> = new Set([
  'browser_tabs',
  'browser_snapshot',
  'browser_screenshot',
  'browser_wait_for',
])
/** Calls that can change a page, asked about in plan mode wherever they are. */
const CHANGES: ReadonlySet<BrowserToolName> = new Set(['browser_act', 'browser_evaluate'])

export interface BrowserToolsContext {
  db: Database
  /** Main, once it's connected. */
  host: () => Pick<HostClient, 'call'> | undefined
  /** Whether "Allow agents to use previews" is on. */
  enabled: () => boolean
}

export function createBrowser({ db, host, enabled }: BrowserToolsContext) {
  /** Yeses given and not yet used: one for each call, by chat, tool and site. */
  const granted = new Map<string, number>()
  const key = (caller: ToolCaller, tool: BrowserToolName, site: string) =>
    `${caller.sessionId} ${tool} ${site}`

  function sitesOf(workspaceId: string): string[] {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace || workspace.state === 'archived') {
      throw new ProtocolError('not_found', 'The workspace is gone or archived.')
    }
    const repo = db.reads.getRepo(workspace.repoId)
    return (repo?.previewUrls ?? []).map((url) => withPort(url, workspace.port))
  }

  function main(
    workspaceId: string,
    operation: PreviewOperation,
    permitted: string[] = [],
  ): Promise<HostCallOutput<'preview.agent'>> {
    const connected = host()
    if (!connected) throw new ProtocolError('backend_unavailable', 'The app isn’t ready yet.')
    return connected.call('preview.agent', {
      workspaceId,
      sites: sitesOf(workspaceId),
      permitted,
      operation,
    })
  }

  /** The address a call would use: the one it names, or where its tab is. */
  async function addressOf<N extends BrowserToolName>(
    tool: N,
    input: BrowserToolInput<N>,
    workspaceId: string,
  ): Promise<string | undefined> {
    if (tool === 'browser_tabs') return undefined
    const { url, port, tabId, action } = input as {
      url?: string
      port?: number
      tabId?: string
      action?: 'back' | 'forward' | 'reload'
    }
    const named = port !== undefined && tool === 'browser_open' ? String(port) : url
    if (named !== undefined) {
      const address = previewAddress(named)
      if (!address) {
        throw new ProtocolError('invalid_input', `${named} isn’t a web address or a port.`)
      }
      return address
    }
    if (tool === 'browser_open') {
      throw new ProtocolError('invalid_input', 'Give a url or a port to open.')
    }
    if (tool === 'browser_navigate' && action === undefined) {
      throw new ProtocolError('invalid_input', 'Give a url, or an action: back, forward or reload.')
    }
    const { result } = await main(workspaceId, { kind: 'where', tabId, action })
    const where = z.object({ url: z.string() }).parse(result).url
    if (!where) {
      throw new ProtocolError('not_found', 'No preview tab is open there. Use browser_open first.')
    }
    return where
  }

  function operation<N extends BrowserToolName>(
    tool: N,
    input: BrowserToolInput<N>,
    address: string | undefined,
  ): PreviewOperation {
    switch (tool) {
      case 'browser_tabs':
        return { kind: 'tabs' }
      case 'browser_open':
        return {
          kind: 'open',
          url: address ?? '',
          newTab: (input as BrowserToolInput<'browser_open'>).newTab,
        }
      case 'browser_navigate': {
        const { tabId, url, action } = input as BrowserToolInput<'browser_navigate'>
        return { kind: 'navigate', tabId, action, url: url === undefined ? undefined : address }
      }
      case 'browser_wait_for':
        return { kind: 'wait', ...(input as BrowserToolInput<'browser_wait_for'>) }
      default:
        return {
          kind: tool.slice('browser_'.length),
          ...input,
        } as PreviewOperation
    }
  }

  async function run<N extends BrowserToolName>(
    tool: N,
    input: BrowserToolInput<N>,
    caller: ToolCaller,
  ): Promise<ToolAnswer> {
    if (!enabled()) {
      throw new ProtocolError('invalid_input', 'The user has turned off preview use by agents.')
    }
    const sites = sitesOf(caller.workspaceId)
    const address = await addressOf(tool, input, caller.workspaceId)
    if (address && !previewAllows(address, sites)) {
      throw new ProtocolError(
        'invalid_input',
        `The preview only opens servers on this Mac${sites.length ? ` and ${sites.join(', ')}` : ''}, not ${address}.`,
      )
    }
    const site = address ? siteElsewhere(address) : undefined
    if (site) {
      const yes = key(caller, tool, site)
      const left = granted.get(yes) ?? 0
      if (left === 0) {
        throw new ProtocolError(
          'invalid_input',
          `${site} needs the user’s approval, which this call doesn’t have: the page may have moved since it was made. Call the tool again.`,
        )
      }
      granted.set(yes, left - 1)
    }
    const { result, screenshot } = await main(
      caller.workspaceId,
      operation(tool, input, address),
      site ? [site] : [],
    )
    const text = JSON.stringify(result, null, 1)
    return screenshot ? { text, images: [{ data: screenshot, mimeType: 'image/jpeg' }] } : text
  }

  return {
    run,

    /** For the runner: whether a call needs the user first. */
    async askBefore(
      caller: ToolCaller,
      toolName: string,
      input: unknown,
      planning: boolean,
    ): Promise<ApprovalNeeded | undefined> {
      const tool = toolName.replace(`mcp__${SESSION_TOOLS_SERVER}__`, '') as BrowserToolName
      if (!Object.hasOwn(browserToolInputs, tool) || !enabled()) return undefined
      const parsed = z.object(browserToolInputs[tool]).safeParse(input)
      if (!parsed.success) return undefined
      // A call that can't work isn't asked about: running it says why.
      const address = await addressOf(tool, parsed.data, caller.workspaceId).catch(() => undefined)
      const site =
        address && previewAllows(address, sitesOf(caller.workspaceId))
          ? siteElsewhere(address)
          : undefined
      if (site) {
        return {
          note: `This is on ${new URL(site).host}, one of this repository’s preview URLs, not on this Mac. You may be signed in there.`,
          approved: () => {
            const yes = key(caller, tool, site)
            granted.set(yes, (granted.get(yes) ?? 0) + 1)
          },
        }
      }
      if (planning && CHANGES.has(tool)) {
        return { note: 'Plan mode: this could change something.', approved: () => {} }
      }
      return undefined
    },
  }
}

export type Browser = ReturnType<typeof createBrowser>

const DESCRIPTIONS: Record<BrowserToolName, string> = {
  browser_open:
    'Opens a page in the workspace’s browser preview, which the user can see: a server on this Mac (a port, or a localhost address), or one of the repository’s preview URLs. Other sites aren’t available. Answers the tab’s id, address and title.',
  browser_tabs: 'Lists the preview’s tabs.',
  browser_navigate: 'Takes a preview tab to an address, or back, forward or reloads it.',
  browser_snapshot:
    'Reads the page in a preview tab: an outline of its elements, each with a ref (ref_N) to act on, its text, and its console messages and failed requests. Use it before browser_act, and again after the page changes.',
  browser_act:
    'Clicks, types, presses keys, hovers, selects and scrolls in a preview tab, in order, stopping at the first that fails. Elements are named by the ref browser_snapshot gave; each action needs a summary for the user. Choosing files isn’t offered.',
  browser_screenshot: 'A picture of the page in a preview tab.',
  browser_wait_for: 'Waits until the page shows some text, or an element, or the time is up.',
  browser_evaluate:
    'Runs a JavaScript expression in the page and answers its value; await may be used.',
}

/** The tools as a chat's MCP server offers them. */
export function browserServerTools(browser: Browser, caller: ToolCaller): ServerTool[] {
  return (Object.keys(browserToolInputs) as BrowserToolName[]).map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    input: browserToolInputs[name],
    readOnly: READS.has(name),
    run: (input) => browser.run(name, input as never, caller),
  }))
}
