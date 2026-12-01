import { z } from 'zod'

/**
 * The tools that let an agent drive the browser preview: their inputs, and
 * what the backend asks main to do for them. They're on the `batonstand` server, and Claude
 * sees them as `mcp__batonstand__<name>`.
 */

/** Whether agents may use the preview. On by default. */
export const AGENT_PREVIEW_SETTING = 'agent.allowPreviews'

export const MAX_BROWSER_ACTIONS = 20

const tabId = z
  .string()
  .max(64)
  .optional()
  .describe('From browser_tabs; the tab on screen if left out.')
const address = z.string().trim().min(1).max(8192)
const ref = z.string().regex(/^ref_\d{1,9}$/)

export const BrowserAction = z.object({
  action: z.enum(['click', 'type', 'press', 'hover', 'select', 'scroll']),
  ref: ref.optional().describe('An element from browser_snapshot.'),
  x: z.number().optional().describe('Instead of ref: a point in the page, in CSS pixels.'),
  y: z.number().optional(),
  text: z.string().max(10_000).optional().describe('type: replaces what the field holds.'),
  key: z.string().max(100).optional().describe('press: such as Enter, Tab, Shift+Tab or Meta+a.'),
  value: z
    .string()
    .max(10_000)
    .optional()
    .describe('select: an option’s value or label. scroll: pixels, negative for up.'),
  summary: z.string().trim().min(1).max(200).describe('What this does, for the user.'),
})
export type BrowserAction = z.infer<typeof BrowserAction>

export const browserToolInputs = {
  browser_open: {
    url: address.optional(),
    port: z.int().min(1).max(65_535).optional().describe('A server on this Mac.'),
    newTab: z.boolean().optional(),
  },
  browser_tabs: {},
  browser_navigate: {
    tabId,
    url: address.optional(),
    action: z.enum(['back', 'forward', 'reload']).optional(),
  },
  browser_snapshot: { tabId, includeScreenshot: z.boolean().optional() },
  browser_act: { tabId, actions: z.array(BrowserAction).min(1).max(MAX_BROWSER_ACTIONS) },
  browser_screenshot: { tabId, fullPage: z.boolean().optional() },
  browser_wait_for: {
    tabId,
    text: z.string().min(1).max(1000).optional(),
    selectorRef: ref.optional(),
    timeoutMs: z.int().min(0).max(30_000).optional(),
  },
  browser_evaluate: { tabId, expression: z.string().min(1).max(20_000) },
} satisfies Record<string, z.ZodRawShape>

export type BrowserToolName = keyof typeof browserToolInputs
export type BrowserToolInput<N extends BrowserToolName> = z.infer<
  z.ZodObject<(typeof browserToolInputs)[N]>
>

const input = <N extends BrowserToolName>(name: N) => z.object(browserToolInputs[name])

/** What main is asked to do in a workspace's preview. */
export const PreviewOperation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tabs') }),
  /** Where a tab is, or with `action`, where that would take it. Loads nothing. */
  z.object({
    kind: z.literal('where'),
    tabId: z.string().optional(),
    action: z.enum(['back', 'forward', 'reload']).optional(),
  }),
  input('browser_open')
    .omit({ port: true })
    .extend({ kind: z.literal('open'), url: z.string() }),
  input('browser_navigate').extend({ kind: z.literal('navigate') }),
  input('browser_snapshot').extend({ kind: z.literal('snapshot') }),
  input('browser_act').extend({ kind: z.literal('act') }),
  input('browser_screenshot').extend({ kind: z.literal('screenshot') }),
  input('browser_wait_for').extend({ kind: z.literal('wait') }),
  input('browser_evaluate').extend({ kind: z.literal('evaluate') }),
])
export type PreviewOperation = z.infer<typeof PreviewOperation>

/** What the window is asked about its preview tabs. */
export type PreviewRequest =
  | { kind: 'tabs'; workspaceId: string }
  /** Chooses the tab for an address, making one if need be. */
  | { kind: 'open'; workspaceId: string; newTab: boolean }
  /** Makes sure a tab's page is loaded, whatever is on screen. */
  | { kind: 'load'; workspaceId: string; tabId?: string }

export const PreviewReply = z.object({
  tabs: z.array(
    z.object({
      tabId: z.string(),
      url: z.string(),
      title: z.string(),
      active: z.boolean(),
      /** Its page's `webContents`, while it's loaded. */
      webContentsId: z.int().optional(),
    }),
  ),
  /** The tab chosen or loaded. */
  tabId: z.string().optional(),
  /** `load`: its page's `webContents`. */
  webContentsId: z.int().optional(),
  error: z.string().optional(),
})
export type PreviewReply = z.infer<typeof PreviewReply>
