import { z } from 'zod'
import { isLocalHost, parseAddress } from './preview.ts'
import type { UsageEventName } from './usage-events.ts'
import { WorkspaceStatus } from './workspace-status.ts'

/**
 * Extensions: plugins with code. Each runs in a process of its own and does what it
 * does through an API whose permissions the app checks. The manifest here is what a package
 * declares; what it's granted is what the user saw and accepted when installing.
 */

/** An extension's pages are served from `baton-ext://<id>/`, each extension an origin apart. */
export const EXTENSION_SCHEME = 'baton-ext'

export interface NetworkPattern {
  protocol: 'https:' | 'http:'
  /** The host, or what a wildcard's hosts end with. */
  host: string
  /** Any subdomain of `host`, but not `host` itself. */
  wildcard: boolean
  /** Empty for the protocol's usual port. */
  port: string
}

/**
 * A place an extension may ask to reach: `https://host[:port]`, `https://*.domain.tld`, or
 * http on this Mac. No path, name or password. Undefined for anything else.
 */
export function parseNetworkPattern(text: string): NetworkPattern | undefined {
  const parts = /^(https?):\/\/(\*\.)?([^/\\?#@*\s]+)\/?$/i.exec(text)
  if (!parts) return undefined
  const [, scheme, star, rest] = parts
  const url = parseAddress(`${scheme}://${rest}`)
  if (!url?.hostname) return undefined
  const wildcard = star !== undefined
  // `*.com` would be most of the web; a wildcard needs a domain of someone's own under it.
  if (wildcard && !/[^.]\.[a-z][a-z0-9-]*$/i.test(url.hostname)) return undefined
  if (url.protocol === 'http:' && (wildcard || !isLocalHost(url.hostname))) return undefined
  return {
    protocol: url.protocol as NetworkPattern['protocol'],
    host: url.hostname,
    wildcard,
    port: url.port,
  }
}

/** Whether any of the patterns covers an address. */
export function networkAllows(patterns: readonly string[], address: string): boolean {
  const url = parseAddress(address)
  if (!url || url.username || url.password) return false
  return patterns.some((text) => {
    const pattern = parseNetworkPattern(text)
    if (!pattern || url.protocol !== pattern.protocol || url.port !== pattern.port) return false
    return pattern.wildcard
      ? url.hostname.endsWith(`.${pattern.host}`)
      : url.hostname === pattern.host
  })
}

/** What an extension can ask to hear of. `usage` covers every `usage.*` event. */
export const EXTENSION_EVENTS = [
  'workspace.status',
  'session.state',
  'pullRequest.opened',
  'pullRequest.merged',
  'change.created',
  'change.workspace.added',
  'change.workspace.removed',
  'change.status',
  'change.pullRequests',
  'change.archived',
  'usage',
] as const
export const ExtensionEventPermission = z.enum(EXTENSION_EVENTS)

/** What an extension hears. */
export type ExtensionEventName =
  | Exclude<(typeof EXTENSION_EVENTS)[number], 'usage'>
  | UsageEventName

/** The permission that lets an extension hear an event. */
export const eventPermission = (name: string) =>
  `events:${name.startsWith('usage.') ? 'usage' : name}`

/** Events about changes also need `changes:read`: they name a change's workspaces. */
export const isChangeEvent = (name: string) => name.startsWith('change.')

/** A table of an extension's own, which the app makes and keeps its writes to. */
export const TableDeclaration = z
  .strictObject({
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower case letters, digits and “_”')
      .refine((name) => !name.startsWith('sqlite_'), 'is SQLite’s own'),
    columns: z
      .array(
        z.strictObject({
          name: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/, 'letters, digits and “_”'),
          type: z.enum(['text', 'integer', 'real', 'blob']),
        }),
      )
      .min(1)
      .max(30)
      .refine(
        (columns) => new Set(columns.map((c) => c.name.toLowerCase())).size === columns.length,
        'column names must differ',
      ),
    /** Columns that together name a row. */
    primaryKey: z.array(z.string().max(40)).max(8).optional(),
  })
  .refine(
    ({ columns, primaryKey = [] }) =>
      primaryKey.every((key) => columns.some((column) => column.name === key)),
    { message: 'has a primary key naming no column' },
  )
export type TableDeclaration = z.infer<typeof TableDeclaration>

/** The permissions this version of the app can give. A package asking for others is refused. */
export const ExtensionPermissions = z.strictObject({
  network: z
    .array(
      z
        .string()
        .max(300)
        .refine((text) => parseNetworkPattern(text) !== undefined, {
          message: 'must be https://host, https://*.domain or http on this Mac',
        }),
    )
    .max(50)
    .optional(),
  /** Asking the user, as it runs, to allow an address `network` doesn't cover. */
  chosenAddresses: z.boolean().optional(),
  secrets: z.boolean().optional(),
  workspaces: z
    .array(z.enum(['read', 'create', 'update']))
    .max(3)
    .optional(),
  sessions: z
    .array(z.enum(['create', 'send']))
    .max(2)
    .optional(),
  /** Changes: work across workspaces. `create` makes them and adds workspaces; `update` writes. */
  changes: z
    .array(z.enum(['read', 'create', 'update']))
    .max(3)
    .optional(),
  events: z.array(ExtensionEventPermission).max(EXTENSION_EVENTS.length).optional(),
  /** Writing files into workspaces, under `.context/ext/`. */
  workspaceContext: z.boolean().optional(),
  /** Giving agents the tools it contributes. */
  agentTools: z.boolean().optional(),
  /** Asking Claude for text, outside any chat. */
  claude: z.boolean().optional(),
  /** Asking GitHub, signed in as the app is, without being given the sign-in. */
  github: z.boolean().optional(),
})
export type ExtensionPermissions = z.infer<typeof ExtensionPermissions>

const NETWORK = 'network:'
/** Granted for `chosenAddresses`. */
export const CHOSEN_ADDRESSES = 'network.ask'

/**
 * The origin of an address an extension may ask the user to allow: https, or http on this Mac,
 * with no name or password. Undefined for anything else.
 */
export function requestableOrigin(address: string): string | undefined {
  const url = parseAddress(address)
  if (!url || url.username || url.password) return undefined
  return parseNetworkPattern(url.origin)?.wildcard === false ? url.origin : undefined
}

/** Permissions as the lockfile lists what was granted. */
export const permissionList = ({
  network = [],
  chosenAddresses,
  secrets,
  workspaces = [],
  sessions = [],
  changes = [],
  events = [],
  workspaceContext,
  claude,
  github,
}: ExtensionPermissions): string[] => [
  ...new Set([
    ...network.map((pattern) => `${NETWORK}${pattern}`),
    ...(chosenAddresses ? [CHOSEN_ADDRESSES] : []),
    ...(secrets ? ['secrets'] : []),
    ...workspaces.map((what) => `workspaces:${what}`),
    ...sessions.map((what) => `sessions:${what}`),
    ...changes.map((what) => `changes:${what}`),
    ...events.map((name) => `events:${name}`),
    ...(workspaceContext ? ['workspaceContext'] : []),
    ...(claude ? ['claude'] : []),
    ...(github ? ['github'] : []),
  ]),
]

export const grantedNetwork = (granted: readonly string[]): string[] =>
  granted.filter((p) => p.startsWith(NETWORK)).map((p) => p.slice(NETWORK.length))

const PERMISSIONS: Record<string, string> = {
  [CHOSEN_ADDRESSES]: 'Ask you to let it connect to other addresses, one at a time',
  secrets: 'Keep secrets of its own, encrypted with your Keychain',
  'workspaces:read': 'See your repositories and workspaces',
  'workspaces:create': 'Create workspaces, and set their agents to work',
  'workspaces:update': 'Change your workspaces’ status',
  'sessions:create': 'Start chats in your workspaces',
  'sessions:send': 'Send messages to your agents, which act on them',
  'changes:read': 'See your changes: the work you do across several workspaces',
  'changes:create': 'Start changes, and add workspaces to them',
  'changes:update': 'Change your changes’ notes, tickets and status',
  'events:change.created': 'Hear when a change is started',
  'events:change.workspace.added': 'Hear when a workspace joins a change',
  'events:change.workspace.removed': 'Hear when a workspace leaves a change',
  'events:change.status': 'Hear when a change’s status changes',
  'events:change.pullRequests':
    'Hear when all of a change’s pull requests are open, passing or merged',
  'events:change.archived': 'Hear when a change is archived',
  'events:workspace.status': 'Hear when a workspace’s status changes',
  'events:session.state': 'Hear when a chat starts, waits or stops',
  'events:pullRequest.opened': 'Hear when a pull request is opened',
  'events:pullRequest.merged': 'Hear when a pull request is merged',
  'events:usage':
    'Count how you use Batonstand: how often and how long, never your messages, code or file names',
  workspaceContext: 'Add files to your workspaces, in .context/',
  claude: 'Ask Claude questions of its own, using your Claude account',
  github:
    'Use your GitHub sign-in to read and change whatever it can reach on GitHub, without seeing the sign-in',
}

/** A granted permission in words. */
export function describePermission(permission: string): string {
  if (permission.startsWith(TOOL)) {
    const [name = '', reads] = permission.slice(TOOL.length).split(':')
    return reads
      ? `Give your agents the tool ${name}, which it says only reads`
      : `Give your agents the tool ${name}, asking you before each use`
  }
  if (permission.startsWith(TABLE)) {
    const [name = '', columns = ''] = permission.slice(TABLE.length).split(':')
    return `Keep a table of its own, ${name} (${columns.replaceAll(',', ', ')})`
  }
  if (permission.startsWith(NETWORK)) return `Connect to ${permission.slice(NETWORK.length)}`
  if (permission.startsWith(MESSAGES)) {
    return `Look up text matching ${permission.slice(MESSAGES.length)} in the messages you send`
  }
  return Object.hasOwn(PERMISSIONS, permission) ? (PERMISSIONS[permission] ?? '') : permission
}

/** Granted for a mention's `pattern`: what of the user's messages the extension is shown. */
const MESSAGES = 'messages:'
export const messagePermission = (pattern: string) => `${MESSAGES}${pattern}`

/**
 * Granted for each tool it gives agents, `agentTool:<name>`, ending `:read` for one that only
 * reads. One that stops asking before each use is a new permission.
 */
const TOOL = 'agentTool:'
export const toolPermission = ({ name, readOnly }: { name: string; readOnly: boolean }) =>
  `${TOOL}${name}${readOnly ? ':read' : ''}`

/**
 * Granted for each table it declares, `table:<name>:<column> <type>,…`, with a primary key after
 * a further `:`. A table that changes is a new permission.
 */
const TABLE = 'table:'
export const tablePermission = ({ name, columns, primaryKey = [] }: TableDeclaration) =>
  `${TABLE}${name}:${columns.map((c) => `${c.name} ${c.type}`).join(',')}${
    primaryKey.length > 0 ? `:key ${primaryKey.join(' ')}` : ''
  }`

/** The start of the name of every server that holds an extension's tools. */
export const EXTENSION_SERVER_PREFIX = 'ext_'

/**
 * The name of the MCP server that holds an extension's tools, so that agents know one as
 * `mcp__ext_<package>_<6 of its id>__<tool>`.
 */
export function extensionServerName(name: string, id: string): string {
  const readable = name
    .replace(/^@[^/]*\//, '')
    .replace(/^batonstand-/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 16)
    .replace(/-+$/, '')
  return `${EXTENSION_SERVER_PREFIX}${readable || 'extension'}_${id.slice(0, 6)}`
}

const InputSchema = z.object({
  type: z.literal('object'),
  properties: z
    .record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'letters, digits and “_”'),
      z.record(z.string(), z.json()),
    )
    .default({}),
  required: z.array(z.string()).max(100).default([]),
})
export type AgentToolInput = z.infer<typeof InputSchema>

/** A tool's input as the shape agents' tools are declared with. Throws for what it can't read. */
export function agentToolShape({ properties, required }: AgentToolInput): z.ZodRawShape {
  const shape = Object.fromEntries(
    Object.entries(properties).map(([name, property]) => {
      const value = z.fromJSONSchema(property as Parameters<typeof z.fromJSONSchema>[0])
      return [name, required.includes(name) ? value : value.optional()]
    }),
  )
  // The agent is told it as JSON Schema, so it must go back.
  z.toJSONSchema(z.object(shape))
  return shape
}

/** A tool an extension gives agents, answered by `ctx.agentTools.register`. */
export const AgentToolDeclaration = z.object({
  /** Short, as it's part of the name agents know it by. */
  name: z
    .string()
    .max(30)
    .regex(/^[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*$/, 'letters, digits, and single “-” or “_” between'),
  /** What it does and when to use it, for the agent. */
  description: z.string().trim().min(1).max(1000),
  /** The arguments it takes, as JSON Schema; none if left out. */
  inputSchema: InputSchema.prefault({ type: 'object' })
    .refine((schema) => schema.required.every((name) => Object.hasOwn(schema.properties, name)), {
      message: 'requires a property it doesn’t describe',
    })
    .refine((schema) => JSON.stringify(schema).length <= 20_000, { message: 'is too long' })
    .refine(
      (schema) => {
        try {
          agentToolShape(schema)
          return true
        } catch {
          return false
        }
      },
      { message: 'isn’t a JSON Schema this version can read' },
    ),
  /** Whether it only reads. One that doesn't is asked about before each use. */
  readOnly: z.boolean().default(false),
})
export type AgentToolDeclaration = z.infer<typeof AgentToolDeclaration>

/** A mention's `pattern`: a regular expression for what's mentioned just by typing it. */
const Pattern = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (pattern) => {
      try {
        new RegExp(`(?:${pattern})`, 'g')
        // Brackets that only balance once wrapped would change what's wrapped around it.
        new RegExp(pattern, 'g')
        return true
      } catch {
        return false
      }
    },
    { message: 'isn’t a regular expression' },
  )

/** The name of a page or command, within its extension. */
export const ContributionId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/)

/** A file or folder inside the package. */
const PackagePath = z
  .string()
  .min(1)
  .max(200)
  .refine((path) => !path.startsWith('/') && !path.split(/[/\\]/).includes('..'), {
    message: 'must be inside the package',
  })

export const SettingValue = z.union([z.string().max(10_000), z.number(), z.boolean()])
export type SettingValue = z.infer<typeof SettingValue>

const SettingDeclaration = z
  .object({
    type: z.enum(['string', 'number', 'boolean']),
    title: z.string().max(100).optional(),
    description: z.string().max(500).optional(),
    default: SettingValue.optional(),
  })
  .refine((setting) => setting.default === undefined || typeof setting.default === setting.type, {
    message: 'the default isn’t of the setting’s type',
  })

const unique = <T>(of: (item: T) => string) => ({
  check: (items: T[]) => new Set(items.map(of)).size === items.length,
  message: 'names must differ',
})
const pageIds = unique((page: { id: string }) => page.id)

const Contributions = z.object({
  pages: z
    .array(
      z.object({
        id: ContributionId,
        title: z.string().trim().min(1).max(60),
        icon: z.string().max(40).optional(),
      }),
    )
    .max(20)
    .refine(pageIds.check, pageIds.message)
    .default([]),
  /** The pages the app draws itself, as boards, from a provider's data. */
  boards: z
    .array(z.object({ id: ContributionId, provider: ContributionId }))
    .max(20)
    .refine(pageIds.check, pageIds.message)
    .default([]),
  /** What `#` in a message can find, from a provider. */
  mentions: z
    .array(
      z.object({
        trigger: z.literal('#'),
        provider: ContributionId,
        /** What of it is a mention when typed, without picking it after `#`. */
        pattern: Pattern.optional(),
      }),
    )
    .max(5)
    .default([]),
  /** The tools it gives agents. */
  agentTools: z
    .array(AgentToolDeclaration)
    .max(20)
    .refine(unique((tool: { name: string }) => tool.name).check, 'names must differ')
    .default([]),
  /** The pages listed in the sidebar. */
  sidebar: z
    .array(z.object({ page: ContributionId }))
    .max(5)
    .default([]),
  commands: z
    .array(z.object({ id: ContributionId, title: z.string().trim().min(1).max(100) }))
    .max(100)
    .refine(pageIds.check, pageIds.message)
    .default([]),
  settings: z.record(ContributionId, SettingDeclaration).default({}),
  /** The tables of its own database. With any declared, it may use no others. */
  tables: z
    .array(TableDeclaration)
    .max(10)
    .refine(unique((table: { name: string }) => table.name).check, 'names must differ')
    .default([]),
})

/** An extension's `batonstand` field in package.json. */
export const ExtensionManifest = z
  .object({
    kind: z.literal('extension'),
    /** The module the host loads; it exports `activate`. */
    main: PackagePath,
    /** The folder of its pages, with an `index.html`. */
    ui: PackagePath.optional(),
    activationEvents: z.array(z.string().max(100)).max(50).default([]),
    permissions: ExtensionPermissions.prefault({}),
    contributes: Contributions.prefault({}),
  })
  .refine(
    ({ ui, contributes }) =>
      ui !== undefined ||
      contributes.pages.every(({ id }) => contributes.boards.some((board) => board.id === id)),
    { message: 'has pages and no ui folder' },
  )
  .refine(
    ({ contributes }) =>
      contributes.boards.every(({ id }) => contributes.pages.some((p) => p.id === id)),
    { message: 'has a board without a page of the same id' },
  )
  .refine(
    ({ contributes, permissions }) =>
      contributes.mentions.length === 0 || permissions.workspaceContext === true,
    { message: 'has mentions, which need the workspaceContext permission' },
  )
  .refine(
    ({ contributes, permissions }) =>
      contributes.agentTools.length === 0 || permissions.agentTools === true,
    { message: 'has agent tools, which need the agentTools permission' },
  )
  .refine(
    ({ permissions }) =>
      (permissions.events ?? []).every((name) => !isChangeEvent(name)) ||
      (permissions.changes ?? []).includes('read'),
    { message: 'listens for events about changes, which need the changes “read” permission' },
  )
  .refine(
    ({ contributes }) =>
      contributes.sidebar.every(({ page }) => contributes.pages.some((p) => p.id === page)),
    { message: 'lists a page in the sidebar that it doesn’t have' },
  )
export type ExtensionManifest = z.infer<typeof ExtensionManifest>

/** Everything a package asks to be allowed, as it's shown and granted. */
export const manifestPermissions = ({ permissions, contributes }: ExtensionManifest): string[] => [
  ...new Set([
    ...permissionList(permissions),
    ...contributes.mentions.flatMap(({ pattern }) => (pattern ? [messagePermission(pattern)] : [])),
    ...contributes.agentTools.map(toolPermission),
    ...contributes.tables.map(tablePermission),
  ]),
]

/**
 * Setting ("Plan before acting on extensions' messages"): whether an agent plans, and waits for
 * approval, for each message an extension sends. On unless turned off.
 */
export const EXTENSION_PLAN_SETTING = 'extensions.planFirst'

/** Setting ("Disable all extensions"): no extension runs while it's on. */
export const DISABLE_EXTENSIONS_SETTING = 'extensions.disableAll'

const shortText = z.string().max(200)

/** A board as its provider gives it. */
export const BoardData = z.object({
  columns: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        title: shortText,
        wipLimit: z.int().nonnegative().optional(),
      }),
    )
    .max(50),
  cards: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        columnId: z.string().max(200),
        title: z.string().max(500),
        subtitle: z.string().max(500).optional(),
        badges: z.array(z.string().max(50)).max(10).optional(),
        assignee: shortText.optional(),
        /** Opened in the browser. */
        url: z
          .string()
          .max(2000)
          .regex(/^https?:\/\//i)
          .optional(),
        /** The workspace working on it; the card shows how it's doing. */
        linkedWorkspaceId: shortText.optional(),
        /** Its swimlane. */
        laneId: shortText.optional(),
      }),
    )
    .max(2000),
  /** Swimlanes, in order; none draws the board as one row. */
  lanes: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        title: shortText,
        subtitle: shortText.optional(),
        /** Buttons beside its name. */
        actions: z
          .array(z.object({ id: z.string().min(1).max(200), title: z.string().min(1).max(40) }))
          .max(3)
          .optional(),
      }),
    )
    .max(200)
    .default([]),
  /** Choices shown above it, such as which board. */
  options: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        title: z.string().min(1).max(60),
        value: z.string().max(200),
        choices: z
          .array(z.object({ value: z.string().max(200), label: shortText }))
          .min(1)
          .max(200),
      }),
    )
    .max(5)
    .default([]),
  /** What can be done with a card. */
  actions: z
    .array(z.object({ id: z.string().min(1).max(200), title: z.string().min(1).max(100) }))
    .max(20),
  /** Whether cards can be moved between columns. */
  movable: z.boolean(),
  /** Whether a card's details can be asked for, to show when it's clicked. */
  detailed: z.boolean().default(false),
  /** Whether the board has settings of its own, opened from a button beside Refresh. */
  configurable: z.boolean().default(false),
})
export type BoardData = z.infer<typeof BoardData>

/** What a card holds beyond its face, as its provider gives it. */
export const BoardCardDetails = z.object({
  facts: z
    .array(z.object({ label: z.string().min(1).max(60), value: z.string().max(500) }))
    .max(20)
    .default([]),
  /** Markdown. */
  body: z.string().max(200_000).default(''),
})
export type BoardCardDetails = z.infer<typeof BoardCardDetails>

/** A form an extension asks the app to show (`ctx.ui.showDialog`). */
export const ExtensionDialog = z.object({
  title: z.string().trim().min(1).max(100),
  message: z.string().max(2000).optional(),
  confirmLabel: z.string().trim().min(1).max(40).optional(),
  fields: z
    .array(
      z.object({
        id: ContributionId,
        label: z.string().trim().min(1).max(100),
        /** A password's text isn't shown. */
        type: z.enum(['text', 'password', 'multiline', 'select']).default('text'),
        /** A select's choices. */
        options: z
          .array(z.object({ value: z.string().max(500), label: shortText }))
          .max(200)
          .optional(),
        /** What it holds to begin with. */
        value: z.string().max(20_000).optional(),
        required: z.boolean().optional(),
        /** A select the user can search, or a text field that suggests, by `extensions.searchDialog`. */
        search: z.boolean().optional(),
      }),
    )
    .max(20)
    .default([])
    .refine((fields) => new Set(fields.map((f) => f.id)).size === fields.length, {
      message: 'field ids must differ',
    })
    .refine(
      (fields) =>
        fields.every((f) => f.type !== 'select' || f.search || (f.options?.length ?? 0) > 0),
      {
        message: 'a select needs options',
      },
    )
    .refine(
      (fields) => fields.every((f) => !f.search || f.type === 'select' || f.type === 'text'),
      {
        message: 'only a select or a text field can be searched',
      },
    ),
})
export type ExtensionDialog = z.infer<typeof ExtensionDialog>

/** What a dialog's fields hold when it's confirmed: field id → text. */
export const DialogValues = z.record(z.string().max(80), z.string().max(20_000))
export type DialogValues = z.infer<typeof DialogValues>

/** Something `#` found. */
export const MentionResult = z.object({
  id: z.string().min(1).max(300),
  label: z.string().trim().min(1).max(200),
  detail: z.string().max(300).optional(),
})
export type MentionResult = z.infer<typeof MentionResult>

/** What was found, and by which extension and provider. */
export const FoundMention = MentionResult.extend({
  /** The extension's name, and its id for the mention. */
  name: z.string(),
  extension: z.string(),
  provider: z.string(),
})
export type FoundMention = z.infer<typeof FoundMention>

export const ExtensionStatus = z.enum(['stopped', 'starting', 'running', 'failed'])
export type ExtensionStatus = z.infer<typeof ExtensionStatus>

/** An installed extension that's turned on, as windows see it. */
export const ExtensionInfo = z.object({
  name: z.string(),
  version: z.string(),
  /** The host of its pages' addresses. */
  id: z.string(),
  status: ExtensionStatus,
  /** Why it failed. */
  error: z.string().nullable(),
  pages: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      icon: z.string().nullable(),
      sidebar: z.boolean(),
      /** Drawn by the app, from the extension's data. */
      board: z.boolean(),
    }),
  ),
  /** Whether `#` in a message asks it. */
  mentions: z.boolean(),
  /** The addresses the user has allowed it since installing it. */
  addresses: z.array(z.string()),
  commands: z.array(z.object({ id: z.string(), title: z.string() })),
  settings: z.array(
    z.object({
      key: z.string(),
      type: z.enum(['string', 'number', 'boolean']),
      title: z.string(),
      description: z.string().nullable(),
      /** What the user set; null while its default holds. */
      value: SettingValue.nullable(),
      default: SettingValue.nullable(),
    }),
  ),
})
export type ExtensionInfo = z.infer<typeof ExtensionInfo>

/** A ticket an extension asks the app to start a change from (`ctx.changes.start`). */
export const StartChangeRequest = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  /** What the change is for: the dialog's goal, to be edited. */
  goal: z.string().max(20_000).default(''),
  refs: z
    .array(
      z.object({
        kind: z.string().min(1).max(40),
        key: z.string().min(1).max(200),
        url: z.string().max(2000),
        title: z.string().max(500).nullish(),
      }),
    )
    .max(50)
    .default([]),
  /** Repositories ticked to begin with. */
  repositoryIds: z.array(z.string().max(100)).max(20).default([]),
  /** The change the dialog offers to add to, to begin with. */
  changeId: z.string().max(100).optional(),
})
export type StartChangeRequest = z.infer<typeof StartChangeRequest>

/** What the user chose in the start dialog: a new change, or one that exists. */
export const StartChangeAnswer = z.object({
  /** An existing change to add workspaces to; a new one is made if left out. */
  changeId: z.string().max(100).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  goal: z.string().max(20_000).default(''),
  repositories: z
    .array(
      z.object({ repositoryId: z.string().max(100), baseBranch: z.string().max(255).optional() }),
    )
    .min(1)
    .max(20),
})
export type StartChangeAnswer = z.infer<typeof StartChangeAnswer>

export const ExtensionEvent = z.discriminatedUnion('type', [
  /** An extension asks to start a change; answered with `extensions.answerStart`. */
  z.object({
    type: z.literal('startChange'),
    id: z.string(),
    name: z.string(),
    request: StartChangeRequest,
  }),
  z.object({ type: z.literal('startChangeClosed'), id: z.string() }),
  /** What `extensions.list` answers has changed. */
  z.object({ type: z.literal('changed') }),
  /** An extension asks for one of its pages to be shown. */
  z.object({ type: z.literal('openPage'), name: z.string(), page: z.string() }),
  z.object({ type: z.literal('openWorkspace'), name: z.string(), workspaceId: z.string() }),
  /** An extension asks the user something; answered with `extensions.answerDialog`. */
  z.object({
    type: z.literal('dialog'),
    id: z.string(),
    name: z.string(),
    dialog: ExtensionDialog,
    /** The app's own question about it, not words of its own. */
    fromApp: z.boolean().optional(),
  }),
  /** The question no longer stands. */
  z.object({ type: z.literal('dialogClosed'), id: z.string() }),
  /** A board's cards or columns have changed. */
  z.object({ type: z.literal('boardChanged'), name: z.string(), provider: z.string() }),
  /** An extension has something for one of its pages. */
  z.object({
    type: z.literal('pageMessage'),
    name: z.string(),
    page: z.string(),
    message: z.json(),
  }),
])
export type ExtensionEvent = z.infer<typeof ExtensionEvent>

const named = z.object({ name: z.string().max(214) })
const onPage = named.extend({ page: ContributionId })
const onCard = onPage.extend({ cardId: z.string().max(200) })

export const extensionCommands = {
  list: { input: z.object({}), output: z.object({ extensions: z.array(ExtensionInfo) }) },
  /** Starts an extension because one of its pages is on screen. */
  openPage: { input: onPage, output: z.object({}) },
  runCommand: { input: named.extend({ command: ContributionId }), output: z.object({}) },
  /** What a page asks of its extension, and the answer. */
  pageRequest: {
    input: onPage.extend({ message: z.json() }),
    output: z.object({ reply: z.json() }),
  },
  /** Null goes back to the default. */
  setSetting: {
    input: named.extend({ key: ContributionId, value: SettingValue.nullable() }),
    output: z.object({}),
  },
  /** A board page's columns and cards, asked of its extension. */
  board: { input: onPage, output: BoardData },
  moveCard: { input: onCard.extend({ columnId: z.string().max(200) }), output: z.object({}) },
  /** What a card holds beyond its face; null if the provider has no such card. */
  cardDetails: { input: onCard, output: z.object({ details: BoardCardDetails.nullable() }) },
  cardAction: { input: onCard.extend({ actionId: z.string().max(200) }), output: z.object({}) },
  laneAction: {
    input: onPage.extend({ laneId: z.string().max(200), actionId: z.string().max(200) }),
    output: z.object({}),
  },
  /** One of the choices above a board was made. */
  setBoardOption: {
    input: onPage.extend({ optionId: z.string().max(200), value: z.string().max(200) }),
    output: z.object({}),
  },
  /** The board's Settings button was pressed. */
  openBoardSettings: { input: onPage, output: z.object({}) },
  /** Null answer: it was cancelled. */
  answerStart: {
    input: z.object({ id: z.string(), answer: StartChangeAnswer.nullable() }),
    output: z.object({}),
  },
  /** Null values: it was cancelled. */
  answerDialog: {
    input: z.object({ id: z.string(), values: DialogValues.nullable() }),
    output: z.object({}),
  },
  /** The choices an open dialog's searchable field has for what's typed. */
  searchDialog: {
    input: z.object({ id: z.string(), field: ContributionId, query: z.string().max(200) }),
    output: z.object({
      options: z.array(z.object({ value: z.string().max(500), label: shortText })).max(50),
    }),
  },
  /** What every extension's mention providers find for what's typed after `#`. */
  searchMentions: {
    input: z.object({
      query: z.string().max(200),
      /** Where the message is for: extensions turned off there aren't asked. */
      repositoryId: z.string().max(100).optional(),
    }),
    output: z.object({ results: z.array(FoundMention) }),
  },
  /** Takes back an address the user allowed. */
  forgetAddress: { input: named.extend({ address: z.string().max(2000) }), output: z.object({}) },
  /** Starts again an extension that failed. */
  restart: { input: named, output: z.object({}) },
}

/** A workspace as extensions see it. */
export const ExtensionWorkspace = z.object({
  id: z.string(),
  name: z.string(),
  repositoryId: z.string(),
  branch: z.string().nullable(),
  targetBranch: z.string(),
  path: z.string(),
  state: z.enum(['initializing', 'setting_up', 'ready', 'failed', 'archived']),
  status: WorkspaceStatus,
  /** Its chats that are open. */
  sessionIds: z.array(z.string()),
  /** The change it is part of; a workspace on its own is a change of one. */
  changeId: z.string(),
  createdAt: z.number(),
  lastActivityAt: z.number().nullable(),
})
export type ExtensionWorkspace = z.infer<typeof ExtensionWorkspace>

/** A change, as an extension sees it. */
export const ExtensionChange = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string().nullable(),
  /** The branch each of its workspaces starts on. */
  branch: z.string().nullable(),
  /** Its workspaces, in order, archived ones too. */
  workspaceIds: z.array(z.string()),
  refs: z.array(
    z.object({ kind: z.string(), key: z.string(), url: z.string(), title: z.string().nullable() }),
  ),
  status: WorkspaceStatus,
  archived: z.boolean(),
  createdAt: z.number(),
})
export type ExtensionChange = z.infer<typeof ExtensionChange>

/** Main → backend, about the processes it runs for extensions. */
export const ExtensionProcessMessage = z.discriminatedUnion('kind', [
  /** Comes with the port to the process asked for. */
  z.object({ kind: z.literal('extension-port'), key: z.string() }),
  z.object({ kind: z.literal('extension-exit'), key: z.string(), code: z.number() }),
])
export type ExtensionProcessMessage = z.infer<typeof ExtensionProcessMessage>

/** The headings permissions are listed under, in order, and which go under each. */
const PERMISSION_GROUPS: { title: string; holds: (permission: string) => boolean }[] = [
  {
    title: 'The internet',
    holds: (p) => p.startsWith(NETWORK) || p === CHOSEN_ADDRESSES,
  },
  { title: 'GitHub', holds: (p) => p === 'github' },
  { title: 'Claude', holds: (p) => p === 'claude' },
  {
    title: 'Workspaces and chats',
    holds: (p) =>
      p.startsWith('workspaces:') ||
      p.startsWith('sessions:') ||
      p.startsWith('changes:') ||
      p === 'workspaceContext' ||
      (p.startsWith('events:') && p !== 'events:usage'),
  },
  { title: 'Your messages', holds: (p) => p.startsWith(MESSAGES) },
  { title: 'Tools for your agents', holds: (p) => p.startsWith(TOOL) },
  {
    title: 'On this Mac',
    holds: (p) => p === 'secrets' || p.startsWith(TABLE) || p === 'events:usage',
  },
]

/** Permissions said together, as one line, when both are asked. */
const TOGETHER: { both: [string, string]; said: string }[] = [
  {
    both: ['events:pullRequest.opened', 'events:pullRequest.merged'],
    said: 'Hear when a pull request is opened or merged',
  },
  {
    both: ['events:workspace.status', 'events:session.state'],
    said: 'Hear when a workspace’s status changes, and when a chat starts, waits or stops',
  },
]

/**
 * Permissions in words, under headings, for someone deciding whether to allow them: what goes
 * together said once, the addresses it connects to on one line.
 */
export function groupPermissions(permissions: readonly string[]): {
  title: string
  items: string[]
}[] {
  const left = new Set(permissions)
  const said = new Map<string, string>()
  for (const { both, said: words } of TOGETHER) {
    if (both.every((one) => left.has(one))) said.set(both[0], words)
  }
  const unsaid = new Set(
    TOGETHER.filter(({ both }) => both.every((one) => left.has(one))).map(({ both }) => both[1]),
  )
  const addresses = permissions.filter((p) => p.startsWith(NETWORK))
  const groups = PERMISSION_GROUPS.map(({ title, holds }) => {
    const items = permissions.filter(holds).flatMap((permission) => {
      if (unsaid.has(permission)) return []
      if (permission.startsWith(NETWORK)) {
        // Every address on one line, said where the first is.
        if (permission !== addresses[0]) return []
        return `Connect to ${addresses.map((p) => p.slice(NETWORK.length)).join(', ')}`
      }
      if (permission.startsWith(TOOL)) {
        // Under its heading, the tool's name and whether it's asked about are enough.
        const [name = '', reads] = permission.slice(TOOL.length).split(':')
        return reads ? `${name}, which it says only reads` : `${name}, asking you before each use`
      }
      return said.get(permission) ?? describePermission(permission)
    })
    return { title, items }
  })
  const known = new Set(PERMISSION_GROUPS.flatMap(({ holds }) => permissions.filter(holds)))
  const others = permissions.filter((p) => !known.has(p)).map(describePermission)
  return [...groups, { title: 'Other', items: others }].filter(({ items }) => items.length > 0)
}
