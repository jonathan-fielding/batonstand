# Changelog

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
