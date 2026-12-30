/**
 * What an extension is given. Types only: the app provides the implementation, in
 * the process it runs for the extension. A package says which version it needs with
 * `engines.batonstand`.
 *
 * An extension is a module that exports `activate`, and optionally `deactivate`:
 *
 * ```ts
 * export function activate(ctx: ExtensionContext) {
 *   ctx.commands.register('hello', () => ctx.ui.toast('Hello'))
 * }
 * ```
 *
 * Values that cross to the app (storage, page messages) must be JSON.
 */
import type { DatabaseSync } from 'node:sqlite'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export interface Disposable {
  dispose(): void
}

export type SettingValue = string | number | boolean

export interface Commands {
  /** Handles a command the manifest contributes. */
  register(id: string, handler: () => unknown): Disposable
}

export interface Settings {
  /** The user's value, or the manifest's default; undefined without either. */
  get(key: string): SettingValue | undefined
  onDidChange(handler: (key: string) => void): Disposable
}

/** Needs the `secrets` permission. Encrypted, and this extension's own. */
export interface Secrets {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

export interface KeyValueStore {
  get<T extends Json = Json>(key: string): Promise<T | undefined>
  set(key: string, value: Json): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

export interface Storage {
  /** Up to 1 MB a value and 5 MB in all. */
  kv: KeyValueStore
  /**
   * The extension's own database file, opened once. One that declares `contributes.tables` may
   * only read and write those tables on it: anything else, changing the schema included, is
   * refused.
   */
  sqlite(): Promise<DatabaseSync>
  /** Makes a table `contributes.tables` declares, if it isn't there. Needs its permission. */
  createTable(name: string): Promise<void>
}

export interface HttpRequest {
  method?: string
  headers?: Record<string, string> | [string, string][]
  body?: string | Uint8Array | URLSearchParams
}

export interface Http {
  /**
   * A request made by the app, to an address `permissions.network` covers; every redirect must
   * be covered too. Up to 10 MB each way, and 30 seconds.
   */
  fetch(url: string, init?: HttpRequest): Promise<Response>
  /**
   * Needs `permissions.chosenAddresses`. Asks the user to let it connect to an address's
   * origin, https or http on this Mac, such as one they've typed. True once they have, or if
   * it was allowed already. The app words the question, and the user can take it back.
   */
  requestAccess(address: string): Promise<boolean>
}

export interface DialogField {
  id: string
  label: string
  /** `text` unless said. A password's text isn't shown. */
  type?: 'text' | 'password' | 'multiline' | 'select'
  /** A select's choices. */
  options?: { value: string; label: string }[]
  /** What it holds to begin with. */
  value?: string
  required?: boolean
  /**
   * A select that can be searched: the user types, and this gives the choices that fit, up to 50.
   * `options` are what it shows before anything is typed.
   *
   * On a text field it suggests instead: as the user types, it's given the word after the last
   * comma or line break once that's 3 letters long, and the user may pick one to fill it in.
   */
  search?: (query: string) => Promise<{ value: string; label: string }[]>
}

export interface Dialog {
  title: string
  message?: string
  confirmLabel?: string
  fields?: DialogField[]
}

export interface Ui {
  /** A short message in the app's corner, with the extension's name. */
  toast(text: string, options?: { tone?: 'info' | 'success' | 'warning' }): Promise<void>
  /** Shows one of the extension's pages. */
  openPage(id: string): Promise<void>
  openWorkspace(id: string): Promise<void>
  /**
   * Asks the user. Resolves with what the fields held, or undefined if it was cancelled. One
   * at a time; time spent waiting for the user doesn't count against the call that asked.
   */
  showDialog(dialog: Dialog): Promise<Record<string, string> | undefined>
}

export type WorkspaceStatus = 'backlog' | 'in-progress' | 'in-review' | 'done' | 'canceled'

export interface Repository {
  id: string
  name: string
  /**
   * @deprecated Always `'repository'`: projects became changes, one workspace per repository.
   */
  kind: 'repository' | 'project'
  defaultBranch: string
  remoteUrl: string | null
}

export interface Workspace {
  id: string
  name: string
  repositoryId: string
  branch: string | null
  targetBranch: string
  /** Its folder. */
  path: string
  state: 'initializing' | 'setting_up' | 'ready' | 'failed' | 'archived'
  status: WorkspaceStatus
  /** Its open chats. */
  sessionIds: string[]
  /** The change it is part of; a workspace on its own is a change of one. */
  changeId: string
  createdAt: number
  lastActivityAt: number | null
}

/**
 * Needs `workspaces:read` (or `create`), or `changes:read` (or `create`). Repositories the user has turned the extension off in
 * are left out, with their workspaces, and no event about them is heard.
 */
export interface Repositories {
  list(): Promise<Repository[]>
}

export interface NewWorkspace {
  repositoryId: string
  /**
   * Joins this change, starting on its branch and reading its notes; without it, the workspace
   * is a change of one.
   */
  changeId?: string
  /** Letters, digits, `.`, `_` and `-`; one is chosen if left out, or if it's taken. */
  name?: string
  /** The new branch's name. */
  branch?: string
  /** What it starts from; the repository's default branch if left out. */
  baseBranch?: string
  /** The first message to its agent, sent once the workspace is set up. */
  firstSession: { message: string; model?: string; title?: string }
  /**
   * Files put in `ctx.workspaceContext.directory` before the agent starts; needs the
   * `workspaceContext` permission.
   */
  files?: { path: string; contents: string }[]
}

export interface Workspaces {
  /** Needs `workspaces:read`. Archived ones are left out unless asked for. */
  list(filter?: {
    repositoryId?: string
    statuses?: WorkspaceStatus[]
    includeArchived?: boolean
  }): Promise<Workspace[]>
  /** Needs `workspaces:read`. Those that don't exist are left out. */
  get(ids: string[]): Promise<Workspace[]>
  /** Needs `workspaces:create`. */
  create(workspace: NewWorkspace): Promise<{ workspace: Workspace; sessionId: string }>
  /** Needs `workspaces:update`. */
  setStatus(id: string, status: WorkspaceStatus): Promise<void>
}

/** A ticket or issue a change is for. */
export interface ChangeRef {
  /** Who it is from, such as `jira` or `github`. */
  kind: string
  /** Such as `PAY-142` or `org/web#101`. */
  key: string
  /** An http or https address. */
  url: string
  title?: string | null
}

/** Work across one or more workspaces: a goal carried out in several repositories. */
export interface Change {
  id: string
  title: string
  goal: string | null
  /** The branch each of its workspaces starts on. */
  branch: string | null
  /** Its workspaces, in order, archived ones too. */
  workspaceIds: string[]
  refs: ChangeRef[]
  status: WorkspaceStatus
  archived: boolean
  createdAt: number
}

export interface NewChange {
  /** What it's called; the first workspace's name if left out. */
  title?: string
  /** What it is for. */
  goal?: string
  /** The branch each workspace starts on; one is chosen if left out. */
  branch?: string
  /** One workspace is made in each repository, up to 20. */
  repositories: { repositoryId: string; baseBranch?: string }[]
  /** The tickets it is for. */
  refs?: ChangeRef[]
  /**
   * What the agents are asked. With one repository it goes to the workspace's agent once it is
   * set up; with several, to the change's coordinator, which gives each agent its part.
   */
  firstMessage: { message: string; model?: string }
  /** Put in every workspace's `ctx.workspaceContext.directory`; needs `workspaceContext`. */
  files?: { path: string; contents: string }[]
}

/** Needs the `changes` permission: `read`, `create` or `update` as each says. */
export interface Changes {
  /** Needs `changes:read`. Archived ones are left out unless asked for. */
  list(filter?: { includeArchived?: boolean }): Promise<Change[]>
  /** Needs `changes:read`. Those that don't exist are left out. */
  get(ids: string[]): Promise<Change[]>
  /**
   * Needs `changes:create`. The change and a workspace in each repository, with `files` in
   * each. The first message goes to the coordinator when there are several workspaces, or to
   * the one agent once it is set up. A repository that fails is in `failed`.
   */
  create(change: NewChange): Promise<{
    change: Change
    workspaces: Workspace[]
    failed: { repositoryId: string; message: string }[]
  }>
  /**
   * Needs `changes:create`. One more workspace in the change, in a repository it has none in.
   * It starts on the change's branch and reads the change's notes. If the change has other
   * workspaces, the coordinator gets `firstMessage` and gives the new agent its part; the
   * `sessionId` is the new workspace's chat, which waits for it.
   */
  addWorkspace(
    changeId: string,
    workspace: {
      repositoryId: string
      baseBranch?: string
      firstMessage: { message: string; model?: string }
      /** Needs `workspaceContext`. */
      files?: { path: string; contents: string }[]
    },
  ): Promise<{ workspace: Workspace; sessionId: string }>
  /**
   * Needs `changes:create`. Opens the app's own New change dialog filled from a ticket, so the
   * user picks the repositories and whether it is a new change or one that exists. Resolves
   * with what was made, or `undefined` if they cancelled. The first message defaults to the
   * goal as they left it; `files` (needs `workspaceContext`) reach every workspace.
   */
  start(ticket: {
    title?: string
    /** What the change is for; the user may edit it. */
    goal?: string
    refs?: ChangeRef[]
    /** Repositories ticked to begin with. */
    repositoryIds?: string[]
    /** A change the dialog offers to add to, to begin with. */
    changeId?: string
    firstMessage?: { message?: string; model?: string }
    files?: { path: string; contents: string }[]
  }): Promise<
    | {
        change: Change
        workspaces: Workspace[]
        failed: { repositoryId: string; message: string }[]
      }
    | undefined
  >
  /** Needs `changes:update`. Replaces the change's shared notes. */
  setNotes(changeId: string, text: string): Promise<void>
  /** Needs `changes:update`. Adds the tickets the change is for; one already there is kept. */
  link(changeId: string, refs: ChangeRef[]): Promise<Change>
}

export interface Sessions {
  /** Needs `sessions:create`, and `sessions:send` for a message. */
  create(session: {
    workspaceId: string
    title?: string
    message?: string
    model?: string
  }): Promise<{ sessionId: string }>
  /**
   * Needs `sessions:send`. While a turn runs, `queue` waits for it to end and `steer` adds to
   * it; left out, the user's setting decides. The agent plans for the message and waits for
   * the user's approval, and it's always queued, unless the user turned that off.
   */
  send(sessionId: string, text: string, options?: { mode?: 'queue' | 'steer' }): Promise<void>
}

export interface AppEvents {
  'workspace.status': {
    workspaceId: string
    /** The change it is part of. */
    changeId: string
    status: WorkspaceStatus
    previous: WorkspaceStatus
  }
  'session.state': {
    sessionId: string
    workspaceId: string
    changeId: string
    state: 'idle' | 'running' | 'waiting_for_user' | 'error'
    previous: 'idle' | 'running' | 'waiting_for_user' | 'error'
  }
  'pullRequest.opened': PullRequestEvent
  'pullRequest.merged': PullRequestEvent
  /** Each of the following needs `changes: ["read"]` as well as its `events:` permission. */
  'change.created': { changeId: string }
  'change.workspace.added': { changeId: string; workspaceId: string }
  'change.workspace.removed': { changeId: string; workspaceId: string }
  'change.status': { changeId: string; status: WorkspaceStatus; previous: WorkspaceStatus }
  /**
   * Every workspace of the change that isn't archived has a pull request that is `open`, then
   * every one's checks are `passing`, then every one is `merged`. Fired as the change reaches
   * each, once; `pullRequest.*` fires for each repository's own.
   */
  'change.pullRequests': { changeId: string; state: 'open' | 'passing' | 'merged' }
  'change.archived': { changeId: string }
  'usage.launch': { version: string; platform: UsagePlatform; extensionsOn: number }
  'usage.chat.started': { chatKey: string; model: ModelFamily; changeCode?: string }
  'usage.message.sent': {
    chatKey: string
    source: 'user' | 'extension' | 'agent'
    mode: 'normal' | 'queue' | 'steer'
    planMode: boolean
  }
  'usage.turn.finished': {
    chatKey: string
    model: ModelFamily
    durationMs: number
    toolCalls: number
    approvalsAsked: number
    approvalsDenied: number
    outcome: 'completed' | 'stopped' | 'error' | 'usageLimit'
    /** A private code for the change the chat belongs to, if it does. */
    changeCode?: string
  }
  'usage.tool.used': { chatKey: string; tool: UsageTool; mcpServer?: string }
  'usage.approval.decided': {
    tool: UsageTool
    mcpServer?: string
    decision: 'allow' | 'deny'
    scope: 'once' | 'session' | 'always'
  }
  'usage.workspace.changed': {
    action: 'created' | 'archived' | 'removed'
    /** @deprecated Always `'repository'`. */
    kind: 'repository' | 'project'
  }
  /** `changeCode` is a code that only means something on this Mac, as `chatKey` is. */
  'usage.change.created': {
    changeCode: string
    workspaces: number
    repositories: number
    fromTicket: boolean
  }
  'usage.change.workspace': { changeCode: string; action: 'added' | 'removed' }
  'usage.change.message': { changeCode: string }
  'usage.change.shipped': {
    changeCode: string
    stage: 'open' | 'merged'
    durationMs: number
    breaking: boolean
  }
  'usage.change.archived': { changeCode: string }
  'usage.pullRequest': { state: 'opened' | 'merged' }
  'usage.ui.used': {
    surface:
      | 'find'
      | 'fold'
      | 'slashMenu'
      | 'commandPalette'
      | 'settings'
      | 'artifacts'
      | 'board'
      | 'extensionPage'
      | 'extensionCommand'
  }
  'usage.error': { area: 'agent' | 'git' | 'github' | 'extension' | 'app'; code: string }
  'usage.plugin.changed': {
    kind: 'theme' | 'extension'
    action: 'installed' | 'updated' | 'removed' | 'enabled' | 'disabled'
  }
}

export type UsagePlatform = 'darwin' | 'linux' | 'win32' | 'other'
export type ModelFamily = 'default' | 'opus' | 'sonnet' | 'haiku' | 'fable' | 'other'
/** A built-in tool of the agent's by name, or the kind of any other. */
export type UsageTool = string

export interface PullRequestEvent {
  workspaceId: string
  /** The change the workspace is part of. */
  changeId: string
  /** `owner/name`. */
  repository: string
  number: number
  url: string
  title: string | null
}

export interface Events {
  /**
   * Needs `events:<name>`; every `usage.*` event needs `events:usage`. Heard only while the
   * extension is running: list `onStartup` in `activationEvents` to hear what happens from the
   * start.
   */
  on<N extends keyof AppEvents>(name: N, handler: (event: AppEvents[N]) => unknown): Disposable
}

/** Needs the `workspaceContext` permission. */
export interface WorkspaceContext {
  /** Where this extension's files go, from the workspace's folder: `.context/ext/<id>`. */
  directory: string
  /** Writes a file there, up to 5 MB. Returns its path from the workspace's folder. */
  writeFile(workspaceId: string, path: string, contents: string): Promise<string>
}

export interface BoardColumn {
  id: string
  title: string
  /** More cards than this are pointed out. */
  wipLimit?: number
}

export interface BoardCard {
  id: string
  columnId: string
  title: string
  subtitle?: string
  badges?: string[]
  assignee?: string
  /** An http or https address, opened in the browser. */
  url?: string
  /** The workspace working on it: the card shows how it's doing, and opens it. */
  linkedWorkspaceId?: string
  /** The swimlane it's in, of those `getLanes` gives. */
  laneId?: string
}

/**
 * What a card holds beyond its face, shown when it's clicked: in a large window, with its column
 * to change and the board's actions as buttons.
 */
export interface BoardCardDetails {
  /** Short facts shown beside it, such as its priority or who reported it; up to 20. */
  facts?: { label: string; value: string }[]
  /**
   * Its description, comments and the like, as Markdown (GitHub-flavoured); up to 200,000
   * characters. Raw HTML isn't shown, nor pictures from the web.
   */
  body?: string
}

/** A row of the board across its columns, such as an epic's. */
export interface BoardLane {
  id: string
  title: string
  subtitle?: string
  /** Up to 3 buttons beside its name, answered by `runLaneAction`. */
  actions?: { id: string; title: string }[]
}

/** A choice shown above the board, such as which board or which swimlanes. */
export interface BoardOption {
  id: string
  title: string
  /** The choice made, one of `choices`. */
  value: string
  choices: { value: string; label: string }[]
}

/** A board's data; the app draws it. */
export interface BoardProvider {
  getColumns(): BoardColumn[] | Promise<BoardColumn[]>
  /** Up to 2000. */
  getCards(): BoardCard[] | Promise<BoardCard[]>
  /** With it, cards can be dragged between columns. */
  moveCard?(cardId: string, toColumnId: string): unknown
  /** What's offered on each card. */
  actions?: { id: string; title: string }[]
  runAction?(actionId: string, cardId: string): unknown
  /**
   * With it, clicking a card shows what it holds, in the app, instead of opening its `url`.
   * Undefined if there's no such card.
   */
  getCardDetails?(
    cardId: string,
  ): BoardCardDetails | undefined | Promise<BoardCardDetails | undefined>
  /** One of a lane's buttons was pressed; the board is read again after. */
  runLaneAction?(actionId: string, laneId: string): unknown
  /**
   * The rows its cards are put in, in order, empty ones too; asked after `getCards`. A card without a lane, or
   * with one not given, goes in a last row of its own. Without lanes, the board is one row.
   */
  getLanes?(): BoardLane[] | Promise<BoardLane[]>
  /** Choices shown above the board, asked after `getCards`. */
  getOptions?(): BoardOption[] | Promise<BoardOption[]>
  /** The user made a choice; the board is read again after. */
  setOption?(optionId: string, value: string): unknown
  /**
   * With it, a Settings button sits beside Refresh. Pressing it runs this, which can ask the user
   * with `ui.showDialog`; the board is read again after.
   */
  openSettings?(): unknown
  /** Calls `listener` when the board should be read again. */
  onDidChange?(listener: () => void): Disposable | undefined
}

export interface Boards {
  /** For a board the manifest contributes, by its `provider`. */
  registerProvider(id: string, provider: BoardProvider): Disposable
}

/** Needs the `claude` permission. */
export interface Claude {
  /**
   * One answer from Claude, signed in as the user's chats are: text only, with no tools, files
   * or memory of earlier calls. `instructions` says what the job is. Up to 50 seconds.
   */
  ask(request: { prompt: string; instructions: string }): Promise<string>
}

/** What GitHub's GraphQL API answered: data, errors, or some of both. */
export interface GitHubAnswer<T = Json> {
  data?: T | null
  errors?: { message?: string; type?: string; path?: (string | number)[] }[]
}

/** Needs the `github` permission. Asks GitHub as the app is signed in to it. */
export interface GitHub {
  /**
   * A request to GitHub's GraphQL API, signed in as the user chose under Settings → GitHub; the
   * extension never sees the sign-in. Rejects when the app isn't signed in, GitHub refuses the
   * sign-in, or it can't be reached; GraphQL's own errors come in the answer. 30 seconds.
   */
  graphql<T = Json>(query: string, variables?: Record<string, Json>): Promise<GitHubAnswer<T>>
  /** Who the app is signed in to GitHub as, and how; undefined if it isn't. */
  user(): Promise<{ login: string; source: 'app' | 'gh' | 'token' } | undefined>
}

export interface MentionProvider {
  /** What `#query` finds; the first 20 are shown. 5 seconds. */
  search(
    query: string,
  ):
    | { id: string; label: string; detail?: string }[]
    | Promise<{ id: string; label: string; detail?: string }[]>
  /**
   * What a mentioned item holds, saved as a file for the agent to read when the message is
   * sent. 15 seconds, or 5 for words that matched the mention's `pattern`, whose `id` is the
   * matched text. Undefined if there's no such item.
   */
  resolve(
    id: string,
  ):
    | { filename: string; contents: string }
    | undefined
    | Promise<{ filename: string; contents: string } | undefined>
}

export interface Mentions {
  /** For a mention the manifest contributes, by its `provider`. */
  registerProvider(id: string, provider: MentionProvider): Disposable
}

/** Which chat's agent is calling. */
export interface AgentToolCall {
  workspaceId: string
  sessionId: string
}

/** Needs the `agentTools` permission. */
export interface AgentTools {
  /**
   * Answers a tool the manifest contributes, with text for the agent. `input` has been checked
   * against the tool's `inputSchema`. What's thrown is told to the agent as the tool's error.
   * 60 seconds; text over 100,000 characters is cut.
   */
  register(
    name: string,
    handler: (input: Record<string, Json>, call: AgentToolCall) => string | Promise<string>,
  ): Disposable
}

export interface Pages {
  /** Answers what a page asks with `batonstand.request`. */
  register(
    id: string,
    handler: (message: Json) => Json | undefined | Promise<Json | undefined>,
  ): Disposable
  /** Sends to a page that's open: `batonstand.onMessage`. */
  post(id: string, message: Json): Promise<void>
}

export interface ExtensionContext {
  /** The package's name. */
  name: string
  version: string
  commands: Commands
  settings: Settings
  secrets: Secrets
  storage: Storage
  http: Http
  ui: Ui
  pages: Pages
  repositories: Repositories
  workspaces: Workspaces
  sessions: Sessions
  changes: Changes
  events: Events
  workspaceContext: WorkspaceContext
  boards: Boards
  mentions: Mentions
  agentTools: AgentTools
  claude: Claude
  github: GitHub
}

export interface Extension {
  activate(ctx: ExtensionContext): unknown
  /** Called when the extension is turned off, updated or removed, and on quit; 5 seconds. */
  deactivate?(): unknown
}

/**
 * `window.batonstand` in a page, once it has loaded `/__baton/bridge.js`. The theme's colours
 * are CSS variables on the page's root, `--baton-*`.
 */
export interface BatonstandPage {
  /** The id of the page being shown. */
  page: string
  /** Asks the extension, which answers through `ctx.pages.register`. */
  request(message: Json): Promise<Json>
  /** What the extension sends with `ctx.pages.post`. Returns a function that stops listening. */
  onMessage(handler: (message: Json) => void): () => void
}
