# @batonstand/extension-api

The types of Batonstand's extension API, version 1.6.0. Not published yet. An extension that
uses workspaces, sessions, events, boards, mentions, agent tools or dialogs sets
`engines.batonstand` to `^1.1.0`; one that asks Claude, or puts buttons on a
board's swimlanes, to `^1.2.0`; one that counts usage or declares tables, to `^1.3.0`; one that
asks GitHub through the app's sign-in, to `^1.4.0`. A board provider's `getCardDetails` needs
no more: an older app leaves it unasked, and clicking a card opens its link. One that works with
changes (below) sets it to `^1.6.0`.

## A package

```jsonc
{
  "name": "@acme/batonstand-hello",
  "version": "1.0.0",
  "type": "module",
  "keywords": ["batonstand-plugin"],
  "engines": { "batonstand": "^1.0.0" },
  "batonstand": {
    "kind": "extension",
    "main": "./host.js",
    "ui": "./ui",
    "activationEvents": ["onStartup"],
    "permissions": { "network": ["https://api.example.com"], "secrets": true },
    "contributes": {
      "pages": [{ "id": "hello", "title": "Hello" }],
      "sidebar": [{ "page": "hello" }],
      "commands": [{ "id": "greet", "title": "Hello: Greet" }],
      "settings": { "name": { "type": "string", "default": "you" } }
    }
  }
}
```

- Ship the package bundled: `dependencies` are refused. While developing, load its folder with
  **Settings → Find plugins → Load from folder**, and press **Reload** after a change.
- `contributes.settings` declares options of the extension's own, by key: a `type` (`string`,
  `number` or `boolean`) and, optionally, a `title`, `description` and `default`. The user
  changes them with **Options** on its row in **Settings → Installed plugins**. Read them with
  `ctx.settings.get(key)`. They're kept across updates, and deleted when the extension is
  removed. They aren't encrypted: keep passwords and tokens in `ctx.secrets`.
- A dialog field's `type` is `text`, `password`, `multiline` or `select`.
- The extension starts when one of its commands is run or its pages opened, or with the app if it
  lists `onStartup`.
- `chosenAddresses: true` lets it call `ctx.http.requestAccess(address)`: the app asks the user
  to allow that origin (https, or http on this Mac), for an address `network` can't name.
- Permissions: `network` (addresses), `chosenAddresses`, `secrets`, `workspaces` (`read`, `create`, `update`),
  `sessions` (`create`, `send`), `events` (their names), `workspaceContext`, `agentTools`,
  `claude` and `github`.
- `claude: true` lets it call `ctx.claude.ask`, for one answer in text from the user's Claude
  account. Claude is given no tools.
- `github: true` lets it call `ctx.github.graphql(query, variables)`, which the app sends to
  GitHub's GraphQL API signed in as the user chose under **Settings → GitHub** (Batonstand's
  GitHub App, the GitHub CLI or a token). The extension never sees the sign-in, and needs no
  `network` permission for it. `ctx.github.user()` says who's signed in, or `undefined`. What
  it can reach is what that sign-in can: Batonstand's GitHub App reaches only what it's
  installed on and allowed.
- A page listed in `contributes.boards` (`{ "id": "<page id>", "provider": "<name>" }`) is drawn
  by the app from `ctx.boards.registerProvider`, and needs no `ui`. With `getCardDetails`,
  clicking a card shows what it holds in a large window: its facts, and its description and
  comments as Markdown (raw HTML isn't drawn, nor pictures from the web), with a menu to change
  its column and the board's actions as buttons.
- `contributes.mentions` (`{ "trigger": "#", "provider": "<name>" }`) makes `#` in a message
  search `ctx.mentions.registerProvider`; it needs `workspaceContext`. What a mention points
  at is fetched only for messages the user sends.
- A mention may have a `pattern`, such as `[A-Z]+-\\d+`: whole words of a message that match
  it are mentions without being picked, and `resolve` gets the word as its id. Return
  `undefined` for one you don't have. The user is asked to allow the pattern.
- `contributes.agentTools` gives agents tools, answered with `ctx.agentTools.register`. Each
  needs a `name` (30 characters), a `description` for the agent, and, if it takes arguments, an
  `inputSchema`, JSON Schema with `type: "object"`:

  ```jsonc
  {
    "name": "get_issue",
    "description": "Read a ticket by its key.",
    "inputSchema": {
      "type": "object",
      "properties": { "key": { "type": "string" } },
      "required": ["key"]
    },
    "readOnly": true
  }
  ```

  Claude knows it as `mcp__ext_<package>_<6 characters>__get_issue`. A tool without
  `readOnly: true` is asked about before every use. The user sees each tool when installing, so
  a new one, or one that stops asking, needs approval in an update.
- The user can turn an extension off in a repository: it's then left out of what you're given,
  asked to change nothing there, and its mentions and tools aren't offered in its chats.
- Messages the extension sends are planned by the agent and wait for the user's approval,
  unless the user turned that off.
- A page is `ui/index.html`, opened with `?page=<id>`, and loads
  `<script src="/__baton/bridge.js"></script>` first. It's sandboxed: no network, no forms (use
  buttons), no `localStorage`, no inline scripts. It asks its extension for what it needs.
- The `usage` event permission (`"events": ["usage"]`) hears every `usage.*` event: chats started,
  messages sent, turns finished with how long they took, tools used, approvals decided,
  workspaces and pull requests changing, parts of the app used, errors and plugins changing. They
  hold only choices from fixed lists, switches and numbers: no message, code, file, path, branch
  or repository. A chat is told apart by `chatKey`, a code that means something only on that
  Mac. A tool of one of the user's MCP servers is `mcp`, with the server's name only where the
  user chose to show it. Nothing is replayed, so list `onStartup` to hear them all.
- `contributes.tables` declares tables of the extension's own database, each
  `{ "name", "columns": [{ "name", "type" }], "primaryKey"? }`. The user sees them when
  installing. `ctx.storage.createTable(name)` makes one, and the connection `ctx.storage.sqlite()`
  gives may only read and write the declared tables. Code that opens the file itself isn't
  stopped by this: it keeps a mistake from reaching further, not a determined extension.

## Changes

A change is one goal carried out in one or more workspaces, across repositories. Every workspace
belongs to one: `ctx.workspaces.create` makes a change of one unless it is given a `changeId` to
join, and `Workspace.changeId` says which. An extension gets this with the `changes` permission,
`"changes": ["read", "create", "update"]` as it needs each, and engines `^1.6.0`.

```ts
const { change, workspaces, failed } = await ctx.changes.create({
  title: 'Team billing',
  goal: 'Teams pay and see invoices',
  repositories: [{ repositoryId: api }, { repositoryId: web }],
  refs: [{ kind: 'jira', key: 'PAY-1', url: 'https://example.com/PAY-1' }],
  firstMessage: { message: 'Read .context/ext/mine/PAY-1.md and implement it.' },
  files: [{ path: 'PAY-1.md', contents: '# PAY-1' }], // needs `workspaceContext`
})
```

- `changes.list({ includeArchived })` and `changes.get(ids)` need `changes:read`.
- `changes.create(change)` makes a workspace in each repository, on one branch name, with the
  files in each. In a change of one, the first message goes to its agent once it is set up. In a
  change of several, it goes to the change's coordinator, which plans the work and gives each
  agent its part. A repository that fails is in `failed`; the others carry on.
  `changes.addWorkspace(changeId, workspace)` adds one in a repository the change has none in;
  if the change has other workspaces, the coordinator gets the first message and gives the new
  agent its part. Both need `changes:create`.
- `changes.setNotes(changeId, text)` replaces the change's shared notes, and
  `changes.link(changeId, refs)` adds tickets (an `http` or `https` address each); both need
  `changes:update`.
- `changes.start(ticket)` needs `changes:create` and does not make anything itself: it opens the
  app's own New change dialog filled from the ticket (`title`, `goal`, `refs`, `repositoryIds`
  ticked, a `changeId` to offer adding to), so the user picks the repositories and whether it is
  a new change or one that exists. It resolves with what was made, or `undefined` if they
  cancelled. `firstMessage` and `files` are used as in `create`. An extension should keep to
  `ctx.workspaces.create` where `ctx.changes` is missing, as in an older app.

Events, each also needing `changes:read` for the `change.*` ones: `change.created`,
`change.workspace.added`, `change.workspace.removed`, `change.status`, `change.archived`, and
`change.pullRequests` with `state` `open`, `passing` or `merged`: fired once as every workspace of
the change that isn't archived reaches it (each repository's own pull request still fires
`pullRequest.opened` and `pullRequest.merged`). `workspace.status`, `session.state` and the pull
request events carry `changeId`. An extension turned off in a repository doesn't hear of a change
until it is on in at least one of its workspaces' repositories. Move a ticket on the change's
events, not on one workspace's: the Jira and GitHub Projects plugins do.

### What plugins need to update for changes

Nothing breaks: every existing call and event works as before. A workspace an extension makes
is a change of one, so `ctx.workspaces.create` is unchanged, and workspace, session and pull
request events only gain a `changeId`. To work with changes, ask for the `changes` permission
and `^1.6.0`. A plugin that moves a ticket should do it on `change.pullRequests`, not on one
workspace's `pullRequest.*`, or a ticket in a change of several moves when the first repository
is ready; Jira and GitHub Projects show how. An older app has no `ctx.changes`: check for it
before using it if the plugin also has to run there.
