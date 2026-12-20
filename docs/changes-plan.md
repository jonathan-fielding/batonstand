# Changes: work across several workspaces

Implementation plan. It was drawn up from an interface prototype (branch
`cross-workspace-changes-ux`) that shows how the screens should look and behave, with made-up data.
The prototype is a throwaway: the screens are rebuilt on real data, starting from its layout and wording.

**Result:** a person can do one piece of work across several repositories as one thing: start it,
talk to every agent at once, keep them in step, open linked pull requests, and see what needs them.
Changes become the way work is done in the app, so the sidebar, Dashboard and creating are reshaped
around them (Home, pinned workspaces, sections and projects go). The interface language stays the
same, and existing themes keep working. Plugins (Jira, GitHub Projects) hand tickets to Claude as
changes.

---

## 1. What a change is

- A **change** is one goal carried out across one or more **workspaces**. "Workspace" keeps its
  meaning: one worktree on one branch in one repository, with its own chats and terminals.
- **Every workspace belongs to a change.** One made on its own is a change of one. It is never
  called that on screen, and has no extra chrome: it opens as the workspace it is. It becomes a
  change of several when another workspace joins it.
- A change has: a title and goal, a proposed branch name that each new workspace starts on (each
  repository gets its own worktree; its branch can then be renamed to suit that repository's rules,
  so the change tracks each workspace's own branch, never one shared name), shared notes, tickets it is for (`refs`), an optional order between
  its workspaces, a coordinator chat, any number of context chats, and a status.
- Not the same as a **project** (`workspaceCheckouts`): a project's one workspace has a checkout in
  each of several repositories and one agent. A change has one workspace, one agent and one chat in
  each repository. Projects are retired in favour of changes (P9.12).

### Words on screen

"Change" means only this. Where the screen says "changes" today for edits to files, it says
**diff** for the panel and its commands, and **edits** in sentences. "Changes requested" stays, as
it is GitHub's name for a review state. A first guess, easy to revisit:

| Today                                                     | Becomes                                                  |
| --------------------------------------------------------- | -------------------------------------------------------- |
| The panel tab **Changes** (with its count), menu item **Changes** | **Diff**                                         |
| Open the changes, Show changes, Show uncommitted changes  | Open the diff, Show diff, Show uncommitted edits         |
| Review changes (menu, palette, shortcut)                  | Review the diff                                           |
| Next / Previous file in the changes                       | Next / Previous file in the diff                          |
| No changes compared with main; This file has no changes in this view | No edits compared with main; This file has no edits in this view |
| Uncommitted changes (the pull request button)             | Uncommitted edits                                         |
| Changes from one turn; Changes to `path`                  | Edits from one turn; Edits to `path`                      |
| Undo changes to this file? / Undo changes                 | Undo edits to this file? / Undo edits                     |
| Changes made since… / changes other chats made since      | Edits made since… / edits other chats made since          |
| The model that reviews a workspace's changes              | The model that reviews a workspace's edits                |
| Changes, "Pull latest" and the next pull request use the new branch | The diff, "Pull latest" and the next pull request use the new branch |
| Line changes (sidebar field)                              | Lines added and removed                                   |

Words for the user's own settings ("Changes apply to chats started afterwards") and verbs ("change
it") stay. The renames land in P9.0, with the e2e and tests that look for the old text.

### Data (SQLite, Drizzle, one migration)

| Table / column                      | Notes                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `changes`                           | id, title (null follows its first workspace), goal, proposed branch, `manual_status` (nullable), created/updated, `archived_at`; notes come with P9.4 |
| `workspaces.change_id`              | required; `change_position` for order; `depends_on` (workspace id, nullable)                                   |
| `change_refs`                       | change id, `kind` (`jira`, `github`), `key`, `url`, `title`; many per change                                   |
| `change_activity` (with P9.7)       | what happened to a change ("web joined", "api updated the notes"); the coordinator's own chat is a session, so its messages are not stored twice |
| `sessions.change_id` (with P9.35)   | the coordinator and context chats: `sessions.workspace_id` becomes nullable (a table rebuild in SQLite, its own migration) and exactly one of the two is set |

Backfill: one change per existing workspace, titled as the workspace is, on its branch. Archived
workspaces get archived changes. The migration is hand-checked on a copy of a real database
(drizzle can drop constraints on some `ALTER` statements).

### Status

A change's stage (`backlog`, `in-progress`, `in-review`, `done`, `canceled`) follows its
workspaces' derived statuses and pull requests, the same rules as `derivedStatus`: in review once
every workspace with changes has an open pull request, done when all are merged, canceled when
archived without a merge. `manual_status` overrides it, which is what dragging a card on the
Dashboard sets. A change of one reports its workspace's status unchanged.

---

## 2. Tasks

Ids are stable. Each is one or two days. Order is dependency order; the tasks of one block can be
split between people.

### Block A: groundwork

| Id    | Task                                                                                                                                                                                               | Check                                                                                                  | State |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----- |
| P9.0  | Use the prototype (branch `parked/changes-prototype`) as the reference for flows and wording, and rename what the screen calls "changes" for edits as in "Words on screen" (strings, menu, palette, shortcuts list, tests and e2e that look for them) | The decisions are answered and the wording is agreed; later tasks follow it | Done |
| P9.1  | Data model and migration: rename the existing sidebar update stream to `SidebarUpdates` / `sidebar.updated`; `changes` and `change_refs`; `workspaces.change_id` (required), `change_position`, `depends_on`; the backfill (each change has its workspace's id); migrations run with foreign keys off and every reference checked after, so rebuilding a table loses nothing; every new workspace makes its change or joins one; `Change` in the protocol, `changeId` on `Workspace`, and `changes.list` / `changes.get`. The commands that change a change come with the service (P9.2); the coordinator's own records come with P9.7 | Migrating a database with N workspaces gives N changes of one; every old flow still passes             | Done |
| P9.2  | Changes service: create a change across several repositories (one worktree each, on the shared branch, from each repository's default or chosen base), add a workspace, remove one, rename, archive and restore; a `changes` stream like `workspaces.changes` | Two fixture repositories give two worktrees on one branch; one repository failing reports it, leaves the others, and leaves nothing half-made | To do |
| P9.3  | Every workspace gets a change: `workspaces.create` makes a change of one, or joins `changeId`; create-from (PR, branch, issue) too; removing a repository or archiving a workspace updates its change | A workspace made as today appears in a change of one; the packaged e2e for new workspaces is unchanged | To do |
| P9.35 | Chats that belong to a change: `sessions.workspace_id` nullable with `sessions.change_id`; the session service, runners, folder, approvals, usage, unread and tabs work for a change chat; what has no meaning there (terminals, checkpoints, rewind, file attachments into a worktree) is hidden for it, guarded in the backend, not just the screen | A change chat starts, resumes after a restart, asks for approval and counts usage; calling a worktree-only command on it is refused with a clear error | To do |
| P9.36 | Branch names in a change: every new workspace starts on the change's proposed branch; automatic renaming still runs per workspace, under that repository's own rules, and the change records each workspace's branch as it changes; nothing (linking, the coordinator, plugins) relies on the names matching | Two repositories with different branch rules end on different names and the change still shows, links and merges both | To do |
| P9.4  | Shared notes: one `NOTES.md` per change in the data folder, linked into each workspace's `.context`; a watcher raises "notes changed by the repository X"; the first message of a workspace in a change of several says where they are (our wording, exact-text test in `enrich.test.ts`) | Editing the notes in one workspace shows in another; the agent is told about them                      | To do |
| P9.5  | Order as advice for shipping, not for working: `depends_on` records which workspace is better released first, and is shown on the page and in the pull request notes. It never pauses an agent: every workspace works from the start (see P9.33). A "blocked" state is only for an agent that reports it truly cannot continue | A workspace with an upstream still works and shows its place in the release order | To do |
| P9.6  | Derived status and the "needs you" list: per change the stage and reasons (a workspace waiting, blocked, failing checks, all ready to open pull requests, ready to merge); `changes.attention`    | Unit tests for each reason; the list matches what the Dashboard shows                                  | To do |

### Block B: talking to a change

| Id    | Task                                                                                                                                                                                                                  | Check                                                                                                  | State |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----- |
| P9.7  | Coordinator agent (on the user's chosen agent, P9.37): a session made in the change's folder with the workspaces' paths readable and the change's notes, diffs and pull request state as context. It reads and plans across workspaces and acts only through the change tools in P9.9 (message a workspace's agent, update the notes, suggest a workspace). Its chat is the first tab; replies from workspace agents it messages show in it, labelled by workspace. A message can also go straight to one workspace's own chat. How its turns work: it uses `SendSessionMessage`, `WaitForSessions` and `ListSessionMessages`, scoped to its own change's sessions (each workspace's main chat, made if missing); it waits for replies up to the existing cap, then ends its turn saying who it is waiting on, and the app wakes it with a short note when they finish, so it never polls. A workspace waiting for approval or held by a usage limit is reported to it ("web needs you") and shown in Needs you; it cannot approve for the user. Messages to agents in its own change need no approval and each shows in its chat; anything outside the change (a new workspace, another change) needs the user. Stop ends its turn; Stop all also stops the change's agents. It cannot edit a worktree, run commands in one, or open or merge pull requests | You ask for something that spans two workspaces; the coordinator messages each agent once, and the replies show in order; it cannot edit a file in any worktree; a workspace waiting for approval shows in Needs you and the coordinator carries on with the others; it is woken when a slow agent finishes | To do |
| P9.8  | Context chats: a session made in the change's folder with the workspaces' paths added as readable folders, read-only tools, and the change's notes, diffs and pull request state as context; nothing it says reaches the workspace agents | "What's left before the pull requests?" is answered from the diffs; it cannot change a file or message an agent | To do |
| P9.9  | Change tools, through the control tools, for the coordinator (P9.7, built together) and for workspace agents: read the change, read and update the notes, message a sibling workspace (asks first, as other messages do), and suggest a workspace in another repository (a card the user accepts or not) | An agent's suggestion appears as a card; accepting makes the worktree on the shared branch             | To do |
| P9.10 | Run together: start each workspace's run action at once (ports are already ten apart per workspace); stop all                                                                                                       | Two workspaces' run scripts both start; Stop all ends both                                             | To do |
| P9.37 | Any agent, everywhere: the coordinator, context chats and every workspace a change makes run on the agent and model the user picked (their default, or chosen per change or chat), Claude Code or Copilot alike. The control tools `CreateWorkspace` and `CreateSession` accept any installed agent instead of only `claude`, defaulting to the user's choice; the change tools work over each agent's MCP support | A change made with Copilot as the default has a Copilot coordinator and Copilot workspaces that message each other; `CreateWorkspace` with `agent: copilot` works | To do |
| P9.38 | Setting up a change: each workspace runs its own setup script in parallel and keeps today's states, log and Retry; each agent's first message waits only for its own workspace; the coordinator starts at once, knows who is still setting up, and its messages queue behind setup; "Setting up 2 of 3" on the change header, sidebar group and Dashboard card; a failure marks only that workspace, goes to Needs you and is told to the coordinator; cancelling the change stops every running script; at most three setup scripts run at once across the app, the rest shown as "Waiting to set up" | Three workspaces with one slow and one failing script: the fast one's agent starts first, the failure shows in Needs you with Retry, the coordinator is told; a fourth setup waits until one of three ends | To do |
| P9.39 | Base branches in a change: each workspace starts from its own repository's default branch, changeable per repository in the New change dialog (under Advanced); behind counts per workspace on the Overview and summed on the header; **Pull latest for all** runs the existing Pull latest in each workspace in turn, a conflict stops only that workspace (Needs you, its own agent asked to resolve it); no workspace ever builds on a sibling's unmerged branch; when a sibling's pull request merges, the others' agents and the coordinator get a short note, with no automatic pull; a workspace downstream of a breaking change (P9.34) is told to pull once upstream merges; retargeting stays per workspace | Two repositories on `main` and `develop`; Pull latest for all with one conflict leaves the other updated and the conflict in Needs you; merging one sends the note to the other | To do |
| P9.33 | Independent by default: the first message to each workspace's agent in a change of several says that its part must work and ship on its own, whatever order the repositories are released in or whether the others fail: additive changes first, old and new shapes accepted side by side, new behaviour behind a flag or a default, and no assumption that another repository has changed. The coordinator is given the same rule and checks plans against it (our wording, exact-text test in `enrich.test.ts`) | The first message in each workspace of a two-repository change contains the rule; the coordinator, asked for a plan, produces one in which each part stands alone | To do |
| P9.34 | Breaking changes, said plainly: when a part cannot work alone, the agent says so with the reason (it reports it through a change tool, P9.9), and the change shows a **Breaking change** notice on its page, the Dashboard card and the pull request bodies. The notice names which repository must be released first and suggests a safe way to ship it: add the new alongside the old and remove the old later, a flag, a maintenance window or maintenance mode, or a staged rollout. It is cleared only by the user, and **Merge next** warns before merging out of the safe order | An agent that reports a breaking dependency makes the notice appear with the repository order and the suggested approaches; the pull request bodies carry it; merging out of order asks first | To do |

### Block C: the screens (replace the prototype, which keeps none of its code)

| Id    | Task                                                                                                                                                                                                                                       | Check                                                                                                    | State |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ----- |
| P9.11 | Sidebar: Group by Repository, Change, Status or Ungrouped from the view menu; collapsible repository, change and status groups with one header style and spacing; a change header with its ready count, hover add and archive, and context menu; the Workspaces heading with divider; empty states | Packaged e2e in each grouping: collapse, open, add, archive; the Repository grouping is as before        | To do |
| P9.12 | Remove what the new sidebar replaces: pinned workspaces, sections, the Groups layout, multi-checkout projects (`workspaceCheckouts`, their commands, palette entry and dialog), the Layout setting, the Home page and its menu item, shortcut and palette entry; migrations drop the tables and columns; protocol commands go | The app starts on a database that had them; the settings coverage test passes; no read of a dropped column | To do |
| P9.13 | Creating: the **New** button at the top with its menu, ⌘N as one dialog (one repository, or several, which is a change), the New change dialog, Add a workspace to a change, the + beside Workspaces, palette commands, **+ Add repository…** inside the dialogs | Packaged e2e: make a change across two repositories; add a repository from the dialog                    | To do |
| P9.14 | Repositories page: every repository with path, branch, remote and workspace count, Add repository and Settings; the footer's Add repository goes; the welcome screen keeps its button                                                       | Adding, listing and removing a repository from the page; first run still works                           | To do |
| P9.15 | Dashboard: change cards (progress, per-workspace rows, pull requests, CI), a change of one as a plain card, the Needs-you strip from `changes.attention`, filter, show archived, drag between columns (sets `manual_status`) | Packaged e2e: a card moves and keeps its column; the strip lists a workspace waiting for the user         | To do |
| P9.16 | Change page: Overview (workspaces, combined diff with a tab per repository, notes editor, order, activity), tabs for the coordinator and context chats (new, close), header actions; a change of one opens as its workspace with "+ Add another workspace" | Packaged e2e: tabs, a message to everyone, a context chat, adding a workspace turns a change of one into a group | To do |
| P9.17 | Coordinator chat on the real transcript components: the coordinator's messages to agents, labelled replies, event rows, suggestion cards, the "To: everyone / one" chooser                                                                                      | Gallery fixtures and a snapshot; keyboard and screen-reader pass                                          | To do |
| P9.18 | Archive a change from its page, the Dashboard or the sidebar, with the choice to archive its workspaces; restore brings a change's workspaces back; the existing archive checks run per workspace                                        | A change with two workspaces archives both and restores both; a refused archive says which one and why   | To do |
| P9.43 | Archiving part of a change: archiving one workspace keeps the change going, shows it as an archived row with Restore on the Overview, keeps its pull request in the links and merge order, tells the coordinator, and says so in the confirmation; archive-on-merge archives only the merged workspace, and the change offers to archive itself only when all are merged; archiving the last live workspace archives the change; restoring a change restores its workspaces (some can be unticked); restoring one workspace restores its archived change; a deleted branch is restored from the commit the archive already keeps; an archived change's coordinator and context chats are read-only until restored | Archive one of three workspaces, then restore it from the Overview; merge all with archive-on-merge on and the change offers to archive; restore a change whose branches were deleted | To do |
| P9.40 | Removing a repository in a change: the confirmation names the changes of several it affects and any open pull requests (which are not closed); its workspaces are archived as today; a change of several keeps its other workspaces, notes, chats and refs, logs "web removed with its repository" and tells the coordinator, and its pull request links still list the removed workspace's pull request; a change of one is archived with its workspace; a change with no live workspace left is archived; adding the repository back shows its archived workspaces under their changes, ready to restore | Removing one of two repositories in a change: the confirmation names the change, the change carries on with one workspace and logs it; adding the repository back lets the workspace be restored into the change | To do |
| P9.41 | Finding and following a change: **Go to change…** and quick open matching change titles, ticket keys and branch names (a change of one opens as its workspace); the change's commands in the palette when one is open (Pull latest for all, Open pull requests, Merge next, Archive change, Add a workspace, New chat in change); notifications name the change ("Add team billing · web: needs your approval"), coordinator ones open the change page on its tab, plus two new ones (ready to merge, done) under the existing notification and sound settings; unread on change headers and cards from any of its chats; next attention walks Needs you across changes; next/previous workspace steps through a change's workspaces, a collapsed header being one stop; ⌘1–⌘9 switch a change page's tabs; the change page and its tabs in back/forward history. No deep links (the app has none yet) | Quick open finds a change by ticket key; a notification names the change and opens the right place; back returns from a workspace to its change page | To do |
| P9.42 | Usage of a change: the Overview shows tokens and estimated cost summed over all its chats (workspaces', coordinator, context chats, and workspaces archived out of it), with a breakdown per workspace plus Coordinator and Other chats; worked out on read from the chats' existing totals, nothing stored; where some chats report no cost (Copilot), the total reads "at least $X" with their tokens only; nothing on the Dashboard card; no budgets; its usage events are P9.45's | A change with a Claude and a Copilot workspace shows the breakdown and "at least"; archiving one workspace keeps it in the total | To do |
| P9.19 | The Changes introduction: the one definition used everywhere, the explainer, the Dashboard note, the "group these into a change?" suggestion when workspaces in different repositories share a branch name, a tour stop, the update announcement | The note can be dismissed and stays so; the suggestion appears for matching branches and is dismissible  | To do |

### Block D: shipping a change

| Id    | Task                                                                                                                                                                                                                              | Check                                                                                                         | State |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----- |
| P9.20 | Pull requests for a change: the Create PR prompt knows the change, its tickets and its release order, and carries the breaking-change notice from P9.34; **Open pull requests** asks each workspace's agent in turn; the repository's own prompt still applies                               | Two workspaces each get a pull request whose body names the change and its tickets                             | To do |
| P9.21 | Linking: once more than one pull request exists, a managed block in each body ("Part of …, related …, merge X first"), found by the change's id rather than the branch name, written and kept current through GitHub's API, never touching the rest of the text                           | Opening, closing or merging one updates the others' blocks; a hand-edited body keeps its text                   | To do |
| P9.22 | Merge order: readiness view (checks, reviews, order), **Merge next** using the existing merge path, no promise of atomicity. The user always decides: merging a pull request out of the suggested order, or with a breaking-change notice open, is allowed after a warning that says what could break and the safer order; the change is done when all are merged and offers to archive (extends archive-on-merge)                 | Packaged e2e with the fake GitHub: merging in order marks the change done; an out-of-order merge warns, explains the safer order, and goes ahead when confirmed    | To do |

### Block E: plugins

| Id    | Task                                                                                                                                                                                                                                                                    | Check                                                                                                       | State |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----- |
| P9.23 | Extension API 1.6: `ctx.changes` (`list`, `get`, `create`, `addWorkspace`, `setNotes`, `link`, `start`), `refs`, the events `change.created`, `change.workspace.added`, `change.status`, `change.pullRequests` (all open, all passing, all merged), the `changes` permission, manifest checks, `engines` gating, the per-repository off switch and message approvals as for the rest | A sample extension makes a change across two fixture repositories; one without the permission is refused     | To do |
| P9.44 | Extension events for changes: the existing `workspace.status`, `session.state`, `pullRequest.opened` and `pullRequest.merged` keep firing as today and gain `changeId`; new `change.status`, `change.pullRequests` (all open, all passing, all merged), `change.workspace.added`, `change.workspace.removed` and `change.archived` (part of P9.23), needing `changes: read`; a change of one fires its change events at the same moments as its workspace events; the docs say to follow `change.*` to track work, as `pullRequest.*` fires per repository; the plugin release note says older plugins may move tickets early on a change of several, with no shim | A change of three fires `pullRequest.opened` three times and `change.pullRequests` (all open) once; a change of one fires both at the same moment; a plugin without the permission gets no change events | To do |
| P9.24 | `ctx.changes.start`: the app's own dialog, filled from the plugin's ticket (title, body, refs, files, first message, suggested repositories), choosing a new change or an existing one, adding a repository on the spot; it resolves with the result or nothing | The dialog opens from a plugin call; cancelling resolves undefined; the files reach every workspace          | To do |
| P9.25 | `workspaces.create` keeps working and makes a change of one; `NewWorkspace.changeId` joins an existing change; the old path is covered by tests so older plugins are unaffected                                                                                         | The existing extension tests pass unchanged; an extension with `changeId` joins a change                      | To do |
| P9.26 | Jira: Assign to Claude through `changes.start`; tickets move on the change events (P9.44): In review when all pull requests are open, Done when all merged, back to In progress if a workspace joins later; `ticket → change` mapping with a setting: one change per ticket (the default), grouped by epic, or ask each time; in every mode the dialog lets the user add the ticket to an existing change instead; cards show the change and its progress; the ticket moves on the change's events, not one workspace's; a fallback for older apps | By default each ticket gets its own change; with grouping by epic, two tickets of one epic share one; the ticket moves to In review when all pull requests open | To do |
| P9.27 | GitHub Projects: the same, with issues closed by the right pull request in each repository                                                                                                                                                                              | A change's pull requests each close their own repository's issue on merge                                     | To do |
| P9.28 | Documentation: `packages/extension-api/README.md`, `docs/writing-plugins.md` and the READMEs of Jira, GitHub Projects and Usage; changesets for the extension API and the three plugins                                                                                                            | A new plugin author can follow it without reading the code                                                    | To do |
| P9.45 | Usage events and the Usage plugin (`plugins/analytics`): new usage events, counts and timings only, with a change named by a private code made like a chat's: `usage.change.created` (workspace and repository counts, from a ticket or not, agent), `usage.change.workspace` (added, removed), `usage.change.message` (coordinator to agents: how many, direct or broadcast), `usage.change.shipped` (time from creation to all open and to all merged, breaking-change notice or not, merged out of order or not) and `usage.change.archived`; `changeCode` on the chat and turn events so turns can be summed per change; the plugin records them and its page gains a Changes section (changes started, workspaces per change, coordinator share of turns, time to ship, breaking changes); its README lists what it hears; schema tests that no title, branch, repository name or id leaves | The Usage page shows a change across two repositories with its counts and time to ship; the schema test refuses an event carrying a title | To do |

### Block F: finishing

| Id    | Task                                                                                                                                                                                                     | Check                                                                                                | State |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----- |
| P9.29 | Settings: the default grouping of the sidebar (Repository unless changed); every setting has a control and a test | Changing the default regroups the sidebar; the settings coverage test passes | To do |
| P9.30 | Accessibility and speed: headings, keyboard order, names and states on every new control, a scan of each new page; the sidebar with 200 workspaces in each grouping; the change page with large diffs   | The accessibility e2e covers the new pages; sidebar interactions stay under the existing sidebar budget        | To do |
| P9.31 | Tests: a scripted fake agent that replies per workspace (so the coordinator and several workspace agents can be tested together, in unit tests and the packaged e2e); a packaged e2e with two fixture repositories covering create, coordinator message, pull requests and merge order against the fake GitHub; a test that the independence rule (P9.33) reaches each workspace's agent exactly once, including after a restart and when a workspace joins later; rewrite the e2e suites in section 4 | The packaged e2e jobs pass in CI | To do |
| P9.32 | Release: a minor changeset, the changelog's plain wording, a check of an upgrade on a copy of a real database, and a note on what plugins need to update                                                 | A downloaded build upgrades a populated profile: every workspace is there in a change of one, the screens are the new ones, and the installed themes still render them correctly | To do |

---

## 3. Order of work and milestones

1. **Invisible first (A).** Ship P9.1–P9.3, P9.35 and P9.36 alone: every workspace in a change of one, no new screen.
   If the migration is wrong it shows here, with nothing else on top.
2. **Same release or the next:** P9.11–P9.14 (the sidebar, creating, Repositories), which are
   useful with changes of one only for the layout work, and P9.12's removals.
3. **Changes become usable:** P9.4, P9.7, P9.33, P9.37–P9.39, P9.40–P9.43, P9.15–P9.18 (notes, the coordinator chat, the page, the
   Dashboard, archiving). This is the dogfood point.
4. **Ship a change:** block D, with P9.34 (breaking-change notice).
5. **Plugins:** block E with P9.44 and P9.45, after the API has had a release of its own use.
6. **Finish:** block F; P9.29 can land at any point.

| Milestone              | After tasks                         | Meaning                                                     |
| ---------------------- | ----------------------------------- | ----------------------------------------------------------- |
| **Changes, quiet**     | Block A's P9.1–P9.3, P9.35, P9.36   | The model exists and nothing on screen moves                |
| **Changes, usable**    | Blocks A to C                       | Start, talk to, follow and archive a change across repositories |
| **Changes, shipped**   | Block D                             | Linked pull requests, merge order and breaking-change notices |
| **Changes in plugins** | Block E                             | Tickets handed to Claude as changes; usage counted per change |

------------------- | ----------- | --------------------------------------------------------------------------------- |
| **Changes, quiet**  | P9.1–P9.3   | The model exists and nothing on screen moves                                      |
| **Changes, usable** | up to P9.18 | Start, talk to and archive a change across repositories                           |
| **Changes, shipped**| up to P9.22 | Linked pull requests and merge order                                              |
| **Changes in plugins** | up to P9.28 | Tickets handed to Claude as changes                                            |

---

## 4. From the prototype to the build

The prototype's pieces and what takes their place. Its mock store (`changes-store.ts`) and data
(`changes-mock.ts`) are deleted when the real queries land; the screens are rebuilt on real data,
starting from its layout and wording.

| Prototype piece                                              | Becomes                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `changes-store.ts`, `changes-mock.ts`, the scripted replies  | The `changes` queries and stream (P9.2, P9.7)                                          |
| `ChangeGroups`, the repository and status groups             | The sidebar groupings (P9.11)                                                          |
| `DashboardChanges`, the Needs-you strip                      | Dashboard cards and `changes.attention` (P9.6, P9.15)                                  |
| `ChangesView` overview and chat tabs                         | The change page (P9.16, P9.17)                                                         |
| `MockWorkspaceView`, `MockWorktreePanels`                    | Nothing: a real workspace has the real view; deleted                                   |
| `NewButton`, `NewMenu`, `NewChangeDialog`, `AddWorktreeDialog` | Creating (P9.13)                                                                     |
| `NewWorkspaceDialog` scope switch                            | The one ⌘N dialog (P9.13)                                                              |
| `RepositoriesView`                                           | The Repositories page (P9.14)                                                          |
| `ArchiveChangeDialog`                                        | Archiving a change (P9.18)                                                             |
| `ChangeIntro`, `ChangeNudge`                                 | Introduction and suggestion (P9.19)                                                    |
| `AssignTicketDialog`                                         | The host dialog behind `ctx.changes.start` (P9.24); its entry points on the Dashboard, the palette and the New menu are dropped |
| Removed pinned, sections, Groups, Home, Layout setting       | Done for real in P9.12                                                                 |

The prototype already edited these packaged e2e suites without running them; each is rewritten
against the real screens in P9.31:

| Suite                     | What changes                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------- |
| `sidebar.e2e.ts`          | Pin, section and Groups tests gone; one test per grouping; the nav items without Home          |
| `home.e2e.ts`             | Home gone; what is left (archived workspaces) moves to a `dashboard` or `archive` suite         |
| `palette.e2e.ts`          | Move-to-section gone; New change, Open Repositories and Go to change added                      |
| `projects.e2e.ts`         | Deleted with projects                                                                           |
| `manage.e2e.ts`           | One sidebar layout; the Repositories page                                                       |
| `themes.e2e.ts`           | The Layout control gone from Appearance; themes checked on the change page and Dashboard        |
| `accessibility.e2e.ts`    | Home gone; the change page, Repositories page and New change dialog scanned                     |
| new: `changes.e2e.ts`     | Two repositories: create, coordinator, notes, pull requests, merge order, archive and restore   |

---

## 5. Risks

| Risk                                                                                           | What to do                                                                                                    |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The migration mislinks workspaces, or a database with archived or failed ones breaks it        | Ship P9.1–P9.3 alone first; test on copies of real databases; a rollback path for the first release          |
| Creating across repositories half-succeeds (one clone slow, one branch name taken)             | Create in parallel, report each, keep what worked, and let "Add workspace" retry the rest; each workspace can take another branch name (P9.36) |
| Agents drift apart or overwrite each other's notes                                             | Notes are plain text with the writer named in the activity; context chats read, never write; no agent edits another's worktree |
| Writing into pull request bodies surprises people                                              | A marked block only; never rewrite outside it; off per repository; check the GitHub App's permission first (it may need a scope it doesn't ask for today) |
| Plugin API growth locks in a shape too early                                                   | Ship it as 1.6 behind `engines`, with the sample extension and two real plugins on it before calling it settled |
| The sidebar with many changes gets slow or noisy                                               | The measured budget in P9.30; change headers collapse, and the Repository grouping stays the default         |
| Two meanings of "several repositories" (projects and changes) confuse people                    | Projects are removed (P9.12), so there is one meaning                                  |
| Agents build a part that only works with the others, unnoticed until release | P9.33 asks for independent parts up front; P9.34 makes any exception explicit and visible, and warns before merging out of the safe order |
| Installed themes look wrong on the new screens | The new screens use only existing theme tokens; the theme gallery and the built-in themes are checked on each new page (P9.30) |

---

## 6. Decisions before the tasks start

- [x] **Model.** Decided: every workspace has a change (`change_id` on every workspace, backfilled).
      It keeps every query simple and gives plugins one shape.
- [x] **Pinning.** Decided: pinned workspaces and sections are deleted for real (P9.12).
- [x] **Projects.** Decided: removed, with no migration of their data (very few existing users).
- [x] **Single-workspace changes in the Change grouping.** Decided: every change gets a header, for
      consistency.
- [x] **Coordinator.** Decided: a real coordinator agent from the start (P9.7), acting only through the
      change tools; workspace agents can still be messaged directly.
- [x] **Ticket grouping default for Jira and GitHub Projects.** Decided: one change per ticket, with
      "add to an existing change" offered in the dialog (P9.26).
- [x] **Switch.** Decided: none. Changes are how work is done in the app, so there is no setting to turn them off.
- [x] **Merging.** Decided: manual for now ("Merge next", P9.22); automatic merging can be revisited later.
- [x] **Chats of a change.** Decided: the coordinator and context chats belong to the change itself
      (`sessions.workspace_id` nullable, P9.35), not to a hidden workspace.
- [x] **Branch names.** Decided: a change proposes one name; each workspace may rename its branch to
      suit its repository (P9.36).
- [x] **Code names.** Decided: `change` is the new thing; the existing sidebar update stream is
      renamed (P9.1).
- [x] **On-screen words.** Decided (a first guess, open to change): "workspace" never "worktree";
      "change" only for this; "diff" and "edits" for edits to files (section 1, P9.0).
- [ ] **Hand checks (after each block):** make a change across two real repositories; send one
      message to both agents; open and merge the pull requests in order against real GitHub; assign a
      ticket from real Jira; upgrade a copy of a real database.
