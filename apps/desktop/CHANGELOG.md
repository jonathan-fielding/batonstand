# Changelog

## 0.23.2

### Patch Changes

- [#188](https://github.com/jonathan-fielding/batonstand/pull/188) [`f49ad30`](https://github.com/jonathan-fielding/batonstand/commit/f49ad30722db26f5008c33aded9ed6849b2d8a52) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Update Electron to 45.8.3 for the latest Chromium and V8 security fixes, and update cross-spawn, hono, js-yaml and semver to versions with security fixes.

## 0.23.1

### Patch Changes

- [#184](https://github.com/jonathan-fielding/batonstand/pull/184) [`2c7ed12`](https://github.com/jonathan-fielding/batonstand/commit/2c7ed12a23edb54161d09c19b042529f5c465885) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A change's coordinator and its other chats are now told the full names of the change tools, so they no longer call UpdateNotes and the others by their short names and fail with "No such tool available".

- [#185](https://github.com/jonathan-fielding/batonstand/pull/185) [`86fb0f6`](https://github.com/jonathan-fielding/batonstand/commit/86fb0f64a494522ec23e8843cbe13a0f91b3ee2c) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Paste or drop pictures into the New change dialog: they're attached to the goal and copied into each of the change's workspaces.

## 0.23.0

### Minor Changes

- [#181](https://github.com/jonathan-fielding/batonstand/pull/181) [`0710e6c`](https://github.com/jonathan-fielding/batonstand/commit/0710e6c649c18415aee96452ff058bc432a1aaf0) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A change can now read other repositories for context without changing them. Mark a repository "Read only" when starting a change, add one later with "Read it for context", or type `@` and a repository's name in the first prompt of a new workspace. Batonstand keeps a separate copy of each at the latest commit (or the branch or tag you pick), every agent in the change can read it, and edits there are refused.

### Patch Changes

- [#183](https://github.com/jonathan-fielding/batonstand/pull/183) [`5736c8e`](https://github.com/jonathan-fielding/batonstand/commit/5736c8ea72dd7a4368317eb00919eed5969556fc) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A new change in several repositories now gives your goal to its coordinator, which plans the work and gives each workspace's agent its part, instead of sending the goal to every agent directly. Changes that extensions make or add to go through the coordinator in the same way.

- [#179](https://github.com/jonathan-fielding/batonstand/pull/179) [`2b6b47e`](https://github.com/jonathan-fielding/batonstand/commit/2b6b47ea9f55f6cd188480d6286c4324b8d84583) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The first-run introduction explains changes: the Welcome step starts from one task in one repository, a new step shows how to add another repository to the same change, and both show real cards with made-up data. The tour's "Work across repositories" stop now points at the arrow beside New and comes after the first workspace's stops.

## 0.22.1

### Patch Changes

- [#173](https://github.com/jonathan-fielding/batonstand/pull/173) [`a5096cc`](https://github.com/jonathan-fielding/batonstand/commit/a5096cc999a7503ec10cbaf05ed34b2f1e84048f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Restoring a large checkpoint is faster: the checks for files in the way now run several at a time, and each parent folder is checked once.

- [#176](https://github.com/jonathan-fielding/batonstand/pull/176) [`f9d74ad`](https://github.com/jonathan-fielding/batonstand/commit/f9d74adae6877f7755ea1457cf09c0b179933d2b) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Settings → Appearance no longer has a "Group workspaces by" option. The sidebar's view menu already offers the same choice.

- [#177](https://github.com/jonathan-fielding/batonstand/pull/177) [`cf138e6`](https://github.com/jonathan-fielding/batonstand/commit/cf138e6ca8112df0c3e6d6b51831bf05814dd289) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The sidebar grouped by change now follows the chosen sort, so "Updated" lists the most recently updated changes first.

## 0.22.0

### Minor Changes

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Changes: start one goal in several repositories at once. Each repository gets its own workspace and agent, on one branch name, and a coordinator chat sees them all. A change has its own page (workspaces, release order, shared notes, run together, pull the latest in all) and shows as one card on the Dashboard, with what needs you at the top. The sidebar can group by change. Pinned workspaces, sections, the Groups layout, Home and multi-repository projects are removed: each workspace of a project becomes a change, with a workspace for each of its repositories, on the same folders and branches.

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Extension API 1.6: extensions with the `changes` permission can list, create and read changes, add workspaces to them, set their shared notes and link references. Workspace, session and pull request events carry `changeId`, and new `change.*` events say when a change is created, gains or loses a workspace, moves on, reaches pull requests that are open, passing or merged, or is archived.

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The Repositories page shows each repository as a card, with a search box once there are more than six. A card says what the repository is and links to its website: the description and website on GitHub when its remote is there and you are signed in, otherwise the `description` and `homepage` in its package.json.

### Patch Changes

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The right panel's **Changes** tab is now **Diff**, and edits to files are called edits ("No edits compared with main", "Undo edits", "Uncommitted edits"), so "change" can name a piece of work that spans several workspaces.

- [#168](https://github.com/jonathan-fielding/batonstand/pull/168) [`9013859`](https://github.com/jonathan-fielding/batonstand/commit/9013859e38932c9530ba94c87c55a2ccaed94cef) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - With no repository yet, the Dashboard, Repositories and Artifacts pages each say what they will show, with a way to add a repository, across the whole window instead of beside an empty right panel.

## 0.21.2

### Patch Changes

- [#166](https://github.com/jonathan-fielding/batonstand/pull/166) [`734448d`](https://github.com/jonathan-fielding/batonstand/commit/734448d897762cc5c5e39289835de2a1beff32b2) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Claude can now save to its memory from a workspace. Edits outside the workspace are still refused, but Claude Code's own memory files (`~/.claude/projects/<project>/memory/`) are now allowed, as its plan files already were.

## 0.21.1

### Patch Changes

- [#164](https://github.com/jonathan-fielding/batonstand/pull/164) [`6727b9f`](https://github.com/jonathan-fielding/batonstand/commit/6727b9f55a517706e1b640a95651adf852714398) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - An extension's text field can now suggest matches as you type.

## 0.21.0

### Minor Changes

- [#157](https://github.com/jonathan-fielding/batonstand/pull/157) [`41316ae`](https://github.com/jonathan-fielding/batonstand/commit/41316aee37858207b8a200fcd7131a538bd25105) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Change a workspace's target branch from the git header: a button beside the pull request controls shows the current target and opens a picker of the repository's branches. The Changes list, "Pull latest" and the next pull request use the new branch straight away; a pull request that's already open keeps its base on GitHub, and the dialog says so. It works for each repository of a project workspace.

### Patch Changes

- [#161](https://github.com/jonathan-fielding/batonstand/pull/161) [`fe15a05`](https://github.com/jonathan-fielding/batonstand/commit/fe15a05818bfa711863dbb2287a645f146418766) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - `git add` and `git commit` in a workspace no longer fail now and then with "index.lock: File exists" while Batonstand is open. Batonstand's own git status checks no longer lock or rewrite the index, which also stops each check from setting off another refresh of the diff.

## 0.20.0

### Minor Changes

- [#156](https://github.com/jonathan-fielding/batonstand/pull/156) [`f09a724`](https://github.com/jonathan-fielding/batonstand/commit/f09a7246b05e9a74dc73a5e391564dd4f6a10134) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A board an extension provides can have settings of its own: a "Board settings" button beside Refresh opens them.

- [#153](https://github.com/jonathan-fielding/batonstand/pull/153) [`30fa46f`](https://github.com/jonathan-fielding/batonstand/commit/30fa46fdda239e1d1ea4a0569d34f0b972b247fb) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Pull the latest target branch into a workspace in one step: a "Pull latest" button in the git header when the branch is behind its target, File → Pull Latest from Target (⇧⌘U) and the command palette. It fetches and rebases or merges as `pull.rebase` says, refuses while a rebase or merge is in progress, and on conflicts leaves them in place and offers Resolve conflicts. It works for each repository of a project workspace.

- [#154](https://github.com/jonathan-fielding/batonstand/pull/154) [`ced754b`](https://github.com/jonathan-fielding/batonstand/commit/ced754be9e0f68169a9f2c848c987dd272e9543b) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Per-repository instructions for Create PR, Fix errors, Resolve conflicts, branch renaming, code review and general messages, set on a repository's or project's page with a preview of what's sent. A repository's own text is added to the app's wording; where it has none, Settings' preferences still apply.

## 0.19.0

### Minor Changes

- [#151](https://github.com/jonathan-fielding/batonstand/pull/151) [`e223a3f`](https://github.com/jonathan-fielding/batonstand/commit/e223a3f2e0bccd160257242a47564c8662d1fe44) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A first-run introduction: what a workspace is, a check that your agent (Claude Code or GitHub Copilot), its sign-in and git are in place, with ways to fix what isn't, a theme to choose, the official plugins, and adding a repository (suggested from your usual code folders, and checked for no commits, no remote and a setup command to run) and a first workspace with a starting message. A short tour of the main screen follows. It opens once on a fresh install, and again from Help → Welcome to Batonstand… or "Restart onboarding" in the command palette.

## 0.18.0

### Minor Changes

- [#149](https://github.com/jonathan-fielding/batonstand/pull/149) [`42b7781`](https://github.com/jonathan-fielding/batonstand/commit/42b77810428860495a5222248106cfec6844ce01) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Links in the terminal open in your browser when you ⌘-click them.

## 0.17.3

### Patch Changes

- [#147](https://github.com/jonathan-fielding/batonstand/pull/147) [`297f380`](https://github.com/jonathan-fielding/batonstand/commit/297f380708d3bb7b13c879b246bb2f3af3702a4f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A chat now shows when Claude has left work running in the background, such as a test run or a monitor. It shows what is running and for how long, until Claude picks up again.

  When that work finishes and Claude carries on by itself, that's now a turn of its own, marked in the chat. The chat shows Claude as working, and you're told when it's done or if it failed. Its file changes are listed and can be undone, the pull request status refreshes, and you can stop it or add to it like any other turn.

  Changing the model or effort, or signing in again, no longer stops work Claude has running in the background.

- [#146](https://github.com/jonathan-fielding/batonstand/pull/146) [`ad928b4`](https://github.com/jonathan-fielding/batonstand/commit/ad928b4adadc5313c34f8c3f978e9eba7fc02431) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Jumping to a review comment no longer scrolls the whole app out of view.

## 0.17.2

### Patch Changes

- [#144](https://github.com/jonathan-fielding/batonstand/pull/144) [`33bf6c8`](https://github.com/jonathan-fielding/batonstand/commit/33bf6c84f6707da575428c342406081af70d6512) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - In plan mode, "Allow for this session" on a command now sticks: the same command isn't asked about again for the rest of the session.

## 0.17.1

### Patch Changes

- [#142](https://github.com/jonathan-fielding/batonstand/pull/142) [`c5b7f08`](https://github.com/jonathan-fielding/batonstand/commit/c5b7f08113bc0e1d44c3280c4f338b1005218a25) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Ask less in plan mode: more read-only shell commands (`find`, `rg`, `jq`, `gh pr view`, `pnpm why`, more git reads) run without asking, quoted text such as `grep -E "a(b|c)"` no longer trips the check, and commands your own Claude Code `Bash(...)` allow rules cover are let through.

## 0.17.0

### Minor Changes

- [#135](https://github.com/jonathan-fielding/batonstand/pull/135) [`8165732`](https://github.com/jonathan-fielding/batonstand/commit/8165732631041422999f80be816bf30488f2a3ce) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - GitHub Copilot now has its own page under Agents & environment. It shows whether the Copilot CLI is found and whether you're signed in, with a Check again button, and lists the models your account offers so you can untick the ones you don't want in the model pickers. "Model for new chats" is now one list across both agents, such as "Sonnet 5.5 (Claude Code)" or a Copilot model, and replaces the separate "Agent for new chats" setting. New chats can start with a Copilot model, not only Copilot's default. In a chat nothing has been said in yet, and in the New workspace dialog, the model menu also lists the other agent's models; picking one switches the chat to that agent. In a chat that already has messages, picking the other agent's model asks how to continue: a new chat, a handoff summary written by the current agent, or the whole conversation as a file.

- [#138](https://github.com/jonathan-fielding/batonstand/pull/138) [`4eab9fb`](https://github.com/jonathan-fielding/batonstand/commit/4eab9fb421f008e60d9556e0bff014e7ec00774f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Right-click a repository in the sidebar and choose "Open GitHub repository" to open it on GitHub. The item only appears for repositories whose remote is on GitHub.

- [#139](https://github.com/jonathan-fielding/batonstand/pull/139) [`4e280d4`](https://github.com/jonathan-fielding/batonstand/commit/4e280d4a7bc79801e9bd4daf937f01856f7646ea) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Add a setting to start new chats in plan mode (Settings → Chat).

### Patch Changes

- [#136](https://github.com/jonathan-fielding/batonstand/pull/136) [`9f8a897`](https://github.com/jonathan-fielding/batonstand/commit/9f8a89729f3de0afe98088d5e750d45eacc0ff60) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Pull requests opened with `gh pr create` from a branch that hasn't been renamed yet are now linked to the workspace.

## 0.16.1

### Patch Changes

- [#133](https://github.com/jonathan-fielding/batonstand/pull/133) [`4631219`](https://github.com/jonathan-fielding/batonstand/commit/4631219abd3d8f0d42fec8d07fdf91dfd3cabbf7) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Code blocks in Claude's replies now have a copy button, shown when you hover the block, so you can copy a command in one click.

## 0.16.0

### Minor Changes

- [#108](https://github.com/jonathan-fielding/batonstand/pull/108) [`5d0cdb5`](https://github.com/jonathan-fielding/batonstand/commit/5d0cdb5021b3fc67d46d2d3a19dd70d7f146b48a) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - New setting, **Branch name format** (Settings → Git): lay out renamed branches like `{type}/{ticketId}-{description}`. Batonstand fills in each part from your first message, and leaves out any it can't find, such as a ticket id, along with its separator.

- [#106](https://github.com/jonathan-fielding/batonstand/pull/106) [`9ca5741`](https://github.com/jonathan-fielding/batonstand/commit/9ca5741bcc4e1b6035ce05a5a8bc6e735985bfe8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - New setting, **Caffeinate while agents are running** (Settings → Chat): keeps your Mac from going to sleep while a chat is working. Off unless you turn it on.

- [#109](https://github.com/jonathan-fielding/batonstand/pull/109) [`9e57771`](https://github.com/jonathan-fielding/batonstand/commit/9e57771970a4c778aba5a0c3d2a8ee73aa722b7c) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - GitHub Copilot is now available as a second agent. Pick it under **Settings → Chat → Agent for new chats**; each chat keeps the agent it started with. It uses the Copilot CLI you already have (run `gh copilot` once to download it, then `copilot login`), and gets Batonstand's tools and your MCP servers. It asks before commands and edits when tool approvals are on, and is stopped from editing outside the workspace. Plan mode and rewind aren't available in Copilot chats yet. To use your own model provider, set the `COPILOT_PROVIDER_*` variables in Settings → Environment.

### Patch Changes

- [#119](https://github.com/jonathan-fielding/batonstand/pull/119) [`cb4601e`](https://github.com/jonathan-fielding/batonstand/commit/cb4601ea82bc56388400d402bdfe6a02fe9e6ed3) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Pictures you attach or paste in a Copilot chat are now sent to Copilot as images, so models that can see images look at them directly. If Copilot can't take images, the chat says so.

## 0.15.2

### Patch Changes

- [#102](https://github.com/jonathan-fielding/batonstand/pull/102) [`5dfca4e`](https://github.com/jonathan-fielding/batonstand/commit/5dfca4e1280496ab1fd7d079a18dd820fbb06db9) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Closing a pull request or marking it ready while signed out of GitHub now asks you to sign in.

- [#104](https://github.com/jonathan-fielding/batonstand/pull/104) [`5c0f185`](https://github.com/jonathan-fielding/batonstand/commit/5c0f18574e2be530040a38dc4ed17cb0b30751d5) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Sending a queued message now can no longer start a second turn in a chat that’s already working: the message stays queued.

- [#105](https://github.com/jonathan-fielding/batonstand/pull/105) [`63bcf0a`](https://github.com/jonathan-fielding/batonstand/commit/63bcf0a41f233153c57a3d1695ad795fa90eb79f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Quitting now stops setup scripts that are still running, instead of leaving them behind.

- [#101](https://github.com/jonathan-fielding/batonstand/pull/101) [`8e7d361`](https://github.com/jonathan-fielding/batonstand/commit/8e7d3611b5da37f7dd4b66316a1a7fb86206a0ab) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Stop the app holding on to bookkeeping for chats that have finished or been closed.

## 0.15.1

### Patch Changes

- [#100](https://github.com/jonathan-fielding/batonstand/pull/100) [`8a24c5c`](https://github.com/jonathan-fielding/batonstand/commit/8a24c5c1107f7b9cd5f1a98db2f95b429e4aa9d7) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Code, diffs and files are now shown in Fira Code, unless your theme names its own monospace font.

- [#94](https://github.com/jonathan-fielding/batonstand/pull/94) [`f688e69`](https://github.com/jonathan-fielding/batonstand/commit/f688e69a70d1f8f7e0896623896061c469c761f9) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Settings are now checked when they're saved: a value of the wrong kind is refused instead of being stored and ignored.

- [#97](https://github.com/jonathan-fielding/batonstand/pull/97) [`8e0c63d`](https://github.com/jonathan-fielding/batonstand/commit/8e0c63d49cc2235eb2c7214700f25f3c1f85d41d) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Drag the sidebar items under Home (Dashboard, Artifacts and extension pages) into the order you like, or use Move up and Move down in their right-click menu.

## 0.15.0

### Minor Changes

- [#93](https://github.com/jonathan-fielding/batonstand/pull/93) [`8854d73`](https://github.com/jonathan-fielding/batonstand/commit/8854d733177bd796fc191cee63e5646323f7be32) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Plugins have their own section in Settings (Find plugins, Installed plugins and Plugin options)
  and a Plugins menu. Find plugins opens with a gallery of what's on npm, with each package's
  picture, description and version.

- [#93](https://github.com/jonathan-fielding/batonstand/pull/93) [`8854d73`](https://github.com/jonathan-fielding/batonstand/commit/8854d733177bd796fc191cee63e5646323f7be32) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A plugin's own settings now open from an Options button on its row in Installed plugins.

### Patch Changes

- [#91](https://github.com/jonathan-fielding/batonstand/pull/91) [`f1b4633`](https://github.com/jonathan-fielding/batonstand/commit/f1b4633e67ac39ca64dc3a149f490790da194988) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Long chats open faster, and the app no longer keeps every chat you've opened in memory.

## 0.14.1

### Patch Changes

- [#89](https://github.com/jonathan-fielding/batonstand/pull/89) [`bd9d3d6`](https://github.com/jonathan-fielding/batonstand/commit/bd9d3d68d5e24ad823601aefdcc21c3a44341924) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Show added and changed images when they're opened from Changes.

## 0.14.0

### Minor Changes

- [#84](https://github.com/jonathan-fielding/batonstand/pull/84) [`2067492`](https://github.com/jonathan-fielding/batonstand/commit/2067492e993a8519b89decc6e05341504d9674b8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Clicking a card on a plugin's board shows what it holds in a large window, with a menu to change its column and buttons for the board's actions, such as Assign to Claude. Jira tickets and GitHub Projects issues are read there without going to Jira or GitHub. Board providers give it with the new `getCardDetails`; the plugin API is now 1.5.0.

### Patch Changes

- [#85](https://github.com/jonathan-fielding/batonstand/pull/85) [`fa63888`](https://github.com/jonathan-fielding/batonstand/commit/fa63888cec073800fbe12c5da24adb61d233d282) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Opening a picture from the file tree now shows the picture instead of saying it isn't text.

- [#83](https://github.com/jonathan-fielding/batonstand/pull/83) [`4eb80ec`](https://github.com/jonathan-fielding/batonstand/commit/4eb80eceb7ded394b45cc7ca5a6a8b860f071cc5) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - GitHub Projects no longer says Batonstand isn't signed in to GitHub when it is: asking for the app's sign-in now checks it with GitHub first, rather than reading a status nothing had checked yet. Its sign-in dialog also explains which projects each kind of sign-in sees.

- [#87](https://github.com/jonathan-fielding/batonstand/pull/87) [`7c27093`](https://github.com/jonathan-fielding/batonstand/commit/7c270936753b6e9aad0debb006c6809d5ef663e0) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Make the sidebar cheaper to refresh when chats change status.

## 0.13.0

### Minor Changes

- [#81](https://github.com/jonathan-fielding/batonstand/pull/81) [`efc04e3`](https://github.com/jonathan-fielding/batonstand/commit/efc04e3957acf6d0136d900ea73ba4bc114b5378) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Plugins can ask GitHub through Batonstand's own GitHub sign-in, if they ask to (the new `github` permission), without ever seeing the sign-in. The plugin API is now 1.4.0.

### Patch Changes

- [#81](https://github.com/jonathan-fielding/batonstand/pull/81) [`efc04e3`](https://github.com/jonathan-fielding/batonstand/commit/efc04e3957acf6d0136d900ea73ba4bc114b5378) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Web addresses (https) in an extension's dialog are links that open in your browser.

- [#81](https://github.com/jonathan-fielding/batonstand/pull/81) [`efc04e3`](https://github.com/jonathan-fielding/batonstand/commit/efc04e3957acf6d0136d900ea73ba4bc114b5378) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The plugin install dialog is wider, and lists what an extension asks to do under plain headings, with what goes together said once. Confirmation dialogs keep their title and buttons in view however long they are.

## 0.12.0

### Minor Changes

- [#66](https://github.com/jonathan-fielding/batonstand/pull/66) [`a81c047`](https://github.com/jonathan-fielding/batonstand/commit/a81c0472b9281bd519ee3f0b021c0b38658247a7) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - New chats and workspaces start with the model and effort set in Settings → Chat, which can be left to Claude Code's default. Before, they took whatever was last picked in any chat. A chat now also keeps showing its model after its first message, and "Default" names the model your Claude Code settings choose.

- [#67](https://github.com/jonathan-fielding/batonstand/pull/67) [`5bc23f9`](https://github.com/jonathan-fielding/batonstand/commit/5bc23f9143180467587ec07aade5c93c90a4eb99) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Plugins can now count how you use Batonstand, if they ask to: chats, messages, turns, tools, approvals, errors and parts of the app used, as counts and timings with none of your messages, code or file names. Each MCP server has a "Usage logging" setting, and plugins can declare database tables of their own. The new official plugin `@batonstand/analytics` shows your usage on a page, and keeps it on your Mac.

### Patch Changes

- [#65](https://github.com/jonathan-fielding/batonstand/pull/65) [`9c169b6`](https://github.com/jonathan-fielding/batonstand/commit/9c169b64f08a07b4c768d3d811a03b84f7be4ebc) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - When Claude Code can’t sign in, say so plainly and offer to sign in, use an API key or try again from the chat. Queued messages are held until a turn gets through.

- [#69](https://github.com/jonathan-fielding/batonstand/pull/69) [`e154877`](https://github.com/jonathan-fielding/batonstand/commit/e1548775d9ca302aa41cbefa0a3e5b56b5186805) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Long chats are quicker to send to and finish turns in, as the backend reads less of their history each time. When the app quits, Claude Code is always stopped and the database closed, even if an earlier step fails, and one stray error no longer restarts the backend in the middle of a turn.

## 0.11.0

### Minor Changes

- [#59](https://github.com/jonathan-fielding/batonstand/pull/59) [`7faebd9`](https://github.com/jonathan-fielding/batonstand/commit/7faebd98df798826d3221c0a57c265e1bc650d18) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Chats now show how much of Claude's context window is in use and what the chat has cost, and each turn shows its tokens and cost as well as how long it took.

  When a Claude usage limit stops a turn, the chat holds your messages. Carry on when you like, or have it carry on by itself once the limit resets.

- [#64](https://github.com/jonathan-fielding/batonstand/pull/64) [`0ef5aab`](https://github.com/jonathan-fielding/batonstand/commit/0ef5aabdd709cc8f7032b29d547487099a71f29d) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Make chats easier to read. A finished turn folds its work behind one line, leaving your message,
  anything that needs you and Claude's answer; runs of tool calls are grouped. Sub-agents get a
  card of their own with what they were asked, what they did and their report, and task tools get
  proper cards. Find in chat (⌘F) searches everything, including what's folded, and opens it. ⌃O
  now stays as you left it, and is also in Settings → Chat.

- [#62](https://github.com/jonathan-fielding/batonstand/pull/62) [`29430fb`](https://github.com/jonathan-fielding/batonstand/commit/29430fb58a158246440f4d445d83697fc5084128) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Type `/` at the start of a message to choose from Claude Code's commands: its own, and the skills and commands of your setup, the repository, plugins and MCP servers.

  `/clear` asks whether to clear the chat or start a new one, and `/mcp` opens the MCP server settings.

- [#61](https://github.com/jonathan-fielding/batonstand/pull/61) [`f10a996`](https://github.com/jonathan-fielding/batonstand/commit/f10a996f13e76239376fcf98505eea069c568c6c) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Remove a repository or project, and rename a workspace. Right-click either in the sidebar, in both layouts; removing is also on its settings page. Removing archives its workspaces first and keeps their branches and the repository's folder, but its chats are deleted. A new name changes only what the app shows, not the folder or branch, and Reset name goes back.

### Patch Changes

- [#63](https://github.com/jonathan-fielding/batonstand/pull/63) [`5790c9a`](https://github.com/jonathan-fielding/batonstand/commit/5790c9a853f24a6370d4ae08c750fda512aa8a31) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Long-running chats and terminals no longer lose their GitHub sign-in. Renewing the GitHub App's token ends the one before it, so git and `gh` now get the current token as they run instead of keeping the one they started with.

- [#58](https://github.com/jonathan-fielding/batonstand/pull/58) [`d8fb6a1`](https://github.com/jonathan-fielding/batonstand/commit/d8fb6a1f06f68ae21e1b9102dd657b81b5bfd1f2) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Better with a keyboard and a screen reader: ⇧F10 opens a workspace's menu, the arrow keys move along tabs, the transcript can be scrolled from the keyboard, and the screen reader is told when Claude starts, finishes or waits for you. Headings and button names are clearer, and the main buttons in the Batonstand Dark and Gruvbox Dark themes now have dark text, which is easier to read.

- [#58](https://github.com/jonathan-fielding/batonstand/pull/58) [`d8fb6a1`](https://github.com/jonathan-fielding/batonstand/commit/d8fb6a1f06f68ae21e1b9102dd657b81b5bfd1f2) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Long chats open and scroll quickly: a chat of 2,000 messages that took about twelve seconds to open now opens in under half a second.

## 0.10.0

### Minor Changes

- [#55](https://github.com/jonathan-fielding/batonstand/pull/55) [`c0a8196`](https://github.com/jonathan-fielding/batonstand/commit/c0a819674305a0b3839af6fff7d30af339ead470) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Extensions can put buttons on a board's swimlanes, and, with your permission, ask Claude for text.

### Patch Changes

- [#56](https://github.com/jonathan-fielding/batonstand/pull/56) [`dc89534`](https://github.com/jonathan-fielding/batonstand/commit/dc8953422f22e884e4667091da068dbc5ef5f8e4) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - A workspace is now shown by its branch's name, so it follows when the branch is renamed after your first message. Names chosen by plugins, such as ticket keys, are kept, and the folder on disk doesn't move. Agents are also told that a placeholder branch may be renamed while they work, so they check its name before pushing.

## 0.9.1

### Patch Changes

- [#52](https://github.com/jonathan-fielding/batonstand/pull/52) [`9b8b155`](https://github.com/jonathan-fielding/batonstand/commit/9b8b155659912b60175bbe04a5489bf070ee3feb) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Workspaces no longer link pull requests the agent only read about, such as ones mentioned in a changelog, `git log` or `gh pr view`. The agent's links are now the ones it opens with `gh pr create` or a `create_pull_request` tool, or adds on purpose. Wrong links made before stay until you remove them with the × on their badge.

## 0.9.0

### Minor Changes

- [#48](https://github.com/jonathan-fielding/batonstand/pull/48) [`a87db45`](https://github.com/jonathan-fielding/batonstand/commit/a87db453947b842acc5c7a8697c4c396c8b6337f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Extension boards can group their cards into swimlanes that fold away, and offer choices above the board, such as which board to show.

## 0.8.1

### Patch Changes

- [#46](https://github.com/jonathan-fielding/batonstand/pull/46) [`544a6ec`](https://github.com/jonathan-fielding/batonstand/commit/544a6ec5dd996d8e10375ad3e7614749ced65bc8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - In the Groups layout of the sidebar, repositories sit closer together, and one with no workspaces no longer leaves a gap under its name.

## 0.8.0

### Minor Changes

- [#44](https://github.com/jonathan-fielding/batonstand/pull/44) [`2422b3c`](https://github.com/jonathan-fielding/batonstand/commit/2422b3c26a08bfe753ef4644dbb0cd487835df5e) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Settings → Appearance lists every theme, light ones first, and choosing one is all it takes: the app goes light or dark to suit it.

## 0.7.0

### Minor Changes

- [#35](https://github.com/jonathan-fielding/batonstand/pull/35) [`676014f`](https://github.com/jonathan-fielding/batonstand/commit/676014fd1c9490585a652b46779ee5f22731f9a8) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Settings gains an Advanced page, where you can choose which Claude Code program to run and how many lines of history each terminal keeps. It also gains a Repositories page that opens each repository's own settings, and a search box (⌘F) that finds a settings page by what it covers.

### Patch Changes

- [#40](https://github.com/jonathan-fielding/batonstand/pull/40) [`4ab4c1f`](https://github.com/jonathan-fielding/batonstand/commit/4ab4c1fcf835762f3f6959fb547b2ce7c7735b23) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Pictures an agent puts in its messages now show in the chat, instead of a broken image. A picture is shown when it's a PNG, JPEG, GIF or WebP file inside the workspace, named by its path or a `file:` address; click it to see it large. Others show their description.

- [#37](https://github.com/jonathan-fielding/batonstand/pull/37) [`2f28d73`](https://github.com/jonathan-fielding/batonstand/commit/2f28d736aaa450902054873979a999bc91091b5d) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The workspace header lines its buttons up with the title: Commit and push, linking a pull request and Open in sit in one row beside it, all the same height, the pull request gets its own line below when there is one, and a divider separates the header from the tabs.

- [#36](https://github.com/jonathan-fielding/batonstand/pull/36) [`ebdeb41`](https://github.com/jonathan-fielding/batonstand/commit/ebdeb4106fb91f86212985dbef09ffc572295130) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - New chat (+ or ⌘T) in a workspace with no chat yet opens a second tab beside the first, instead of only giving the first tab a close button.

- [#39](https://github.com/jonathan-fielding/batonstand/pull/39) [`4bea96c`](https://github.com/jonathan-fielding/batonstand/commit/4bea96c688be666a2e2af0d427dcc8d3726abf70) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Updates install again. Checking a downloaded version failed with "directory not empty", because the app in it couldn't be deleted afterwards, and every later try failed the same way without saying so. The leftover is now cleared, and a failed update shows again when you try once more.

## 0.6.0

### Minor Changes

- [#33](https://github.com/jonathan-fielding/batonstand/pull/33) [`2bce62d`](https://github.com/jonathan-fielding/batonstand/commit/2bce62d5beb3bcbabe5b5be344363221e3ef902f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The × on an open pull request in the git header closes it on GitHub, after asking first. On a merged or closed one it still only unlinks it.

### Patch Changes

- [#33](https://github.com/jonathan-fielding/batonstand/pull/33) [`2bce62d`](https://github.com/jonathan-fielding/batonstand/commit/2bce62d5beb3bcbabe5b5be344363221e3ef902f) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The git header keeps one place for the pull request: Create PR (with a menu to make it a draft) until there is one, then the pull request with its checks. A linked pull request whose state hasn't loaded yet no longer offers Create PR beside it.

## 0.5.0

### Minor Changes

- [#30](https://github.com/jonathan-fielding/batonstand/pull/30) [`b95457f`](https://github.com/jonathan-fielding/batonstand/commit/b95457f658fd312d10e488fb5856576c9fa94f14) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Batonstand updates itself from its GitHub releases. It looks for a new version at startup and every six hours (or with Batonstand → Check for Updates…), downloads it, checks its SHA-256 and code signature, and offers to restart. If agents are working it asks first; otherwise the update is installed when you quit. Settings → Updates turns the checks or automatic downloads off, chooses the stable or beta channel, and brings back a skipped version.

### Patch Changes

- [#31](https://github.com/jonathan-fielding/batonstand/pull/31) [`94b2672`](https://github.com/jonathan-fielding/batonstand/commit/94b26723ad8ae1f7f003a7fe611a1172bfe8118a) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The model picker names Claude Code's default model, such as "Default model (Opus 5.5)", before any chat has run: the app asks Claude Code when it opens.

## 0.4.1

### Patch Changes

- [#27](https://github.com/jonathan-fielding/batonstand/pull/27) [`4cdab8e`](https://github.com/jonathan-fielding/batonstand/commit/4cdab8e02b0c036a792661ef14dbb623b9b021c4) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - The model picker names the model Claude Code uses by default, such as "Default model (Opus 5.5)", once a chat has run with it.

- [#28](https://github.com/jonathan-fielding/batonstand/pull/28) [`94ac135`](https://github.com/jonathan-fielding/batonstand/commit/94ac135722133785e38f81dfbee1518bc4fc7870) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Lay out the Groups sidebar more like Slack: each group opens and closes, and repositories in no group sit under their own Other projects section, which also opens and closes. Drag a repository onto Other projects to take it out of its group, or onto a group (even a closed one) to put it in. New groups are made with the + next to the filter button on the Projects heading.

## 0.4.0

### Minor Changes

- [#24](https://github.com/jonathan-fielding/batonstand/pull/24) [`a5f3887`](https://github.com/jonathan-fielding/batonstand/commit/a5f3887c88e776aab7ad14f5a6622319b45c9d85) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Batonstand now runs on Apple Silicon Macs only: releases no longer include an Intel build.

## 0.3.2

### Patch Changes

- [#22](https://github.com/jonathan-fielding/batonstand/pull/22) [`557d6f8`](https://github.com/jonathan-fielding/batonstand/commit/557d6f80a6e13a3afdf6cef3c55251cd37b1156e) Thanks [@jonathan-fielding](https://github.com/jonathan-fielding)! - Make the Groups sidebar clearer: group names are larger and darker, repositories have more room and a bolder name, and each repository's workspaces are indented under it with a line down the side.

## [0.3.1](https://github.com/jonathan-fielding/batonstand/compare/v0.3.0...v0.3.1) (2026-12-02)

### Bug Fixes

- **git:** say why git couldn't be run, and find git where the user's shell does ([#19](https://github.com/jonathan-fielding/batonstand/issues/19)) ([b54c881](https://github.com/jonathan-fielding/batonstand/commit/b54c881be53253cb4eefae2565bbe5df0cd63c89))

## [0.3.0](https://github.com/jonathan-fielding/batonstand/compare/v0.2.1...v0.3.0) (2026-12-02)

### Features

- **environment:** pass variables set in Settings to agents, terminals and scripts ([#14](https://github.com/jonathan-fielding/batonstand/issues/14)) ([4559ad9](https://github.com/jonathan-fielding/batonstand/commit/4559ad947064411e604e9deffe2891293e2a5448))
- **sidebar:** add a Groups layout that groups repositories ([#12](https://github.com/jonathan-fielding/batonstand/issues/12)) ([1d3e0e7](https://github.com/jonathan-fielding/batonstand/commit/1d3e0e7f638fb1021b0f9dcb2cb26e7b16837644))
- **workspaces:** show initialization as a card in the chat instead of a log tab ([#16](https://github.com/jonathan-fielding/batonstand/issues/16)) ([4cd4e80](https://github.com/jonathan-fielding/batonstand/commit/4cd4e80992532c7a2a634d878275295e2297200e))

## [0.2.1](https://github.com/jonathan-fielding/batonstand/compare/v0.2.0...v0.2.1) (2026-12-01)

### Bug Fixes

- **release:** leave the changelog out of the format check ([#13](https://github.com/jonathan-fielding/batonstand/issues/13)) ([8c1b475](https://github.com/jonathan-fielding/batonstand/commit/8c1b4758583f0d2a755eba30833ffa8b2f23bc8d))

## [0.2.0](https://github.com/jonathan-fielding/batonstand/compare/v0.1.0...v0.2.0) (2026-12-01)

### Features

- **settings:** add a control for general preferences, and test that every setting has one ([#10](https://github.com/jonathan-fielding/batonstand/issues/10)) ([1c6056d](https://github.com/jonathan-fielding/batonstand/commit/1c6056d21e29afe67aff3659d9b07d8d78312250))
