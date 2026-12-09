# Batonstand

A local-first desktop app that runs coding agents in parallel, each in its own git worktree, so
you can review, compare and merge their work from one place. It can be extended with plugins.

Batonstand is in early development and is for macOS. Download the latest signed and notarised
build, for Apple Silicon Macs, from the
[Releases](https://github.com/jonathan-fielding/batonstand/releases) page.

## Using it

You need, on the Mac you run it on:

- **Claude Code**, installed and signed in (run `claude` once in a terminal). Batonstand runs
  your own copy and never ships one. If it isn't on your `PATH`, choose it in
  **Settings → Advanced**.
- **Git**. macOS asks to install the Command Line Tools the first time you use it.
- Optionally a **GitHub** account, for pull requests and checks (**Settings → GitHub**).

Add a repository from the sidebar, make a workspace (a git worktree on its own branch) and start
a chat. Everything stays on your Mac, apart from what you send to GitHub and npm, and what
Claude Code itself sends. There is no telemetry. New versions come from this repository's
releases; **Settings → Updates** says when one is out.

## Development

Requires macOS on Apple Silicon, Node 24.22.3 (the version bundled with Electron 45, see
`.nvmrc`) and pnpm 12 (pinned in `packageManager`; `corepack enable` provides it).

```sh
pnpm install    # also downloads Electron
pnpm dev        # the app, with live reload. Its data is kept apart, in "Batonstand Dev"
pnpm check      # Biome lint + format check, typecheck (tsc -b), Vitest, builds
pnpm format     # apply Biome fixes
pnpm test:e2e   # builds the app and drives it; opens windows (see CONTRIBUTING.md)
```

The first `pnpm dev` or build downloads two small pinned tools (ripgrep and GitHub's `gh`),
checks them against a SHA-256 and keeps them under `resources/`.

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers the workflow, tests and what a pull request needs.

## Plugins

Themes and extensions are npm packages people install from **Settings → Find plugins**. To make one,
read [`docs/writing-plugins.md`](docs/writing-plugins.md).

## Releasing

A change people will notice, such as a new feature or a fix, comes with a changeset: run
`pnpm changeset`, say which package changes and how, and commit the file it writes. Releases are
made from those files, not from commit messages; see [`.changeset/README.md`](.changeset/README.md).
The Release workflow keeps a "Version packages" pull request up to date, and merging it builds and
publishes the app.

## Layout

- `apps/desktop`: Electron main, preload and renderer (electron-vite); the themes that ship
  inside the app are in `apps/desktop/themes`
- `packages/protocol`: zod command and event schemas shared by every process
- `packages/backend`: the `utilityProcess` backend
- `packages/ui`: React components
- `packages/theme-schema`: theme tokens and the theme package format
- `packages/extension-api`: the types extensions are written against
- `packages/agent-claude`, `packages/agent-copilot`, `packages/logger`: the Claude Code and GitHub Copilot runners, and logging
- `themes/`: official themes people can install, published to npm (see `themes/README.md`)
- `plugins/`: official plugins people can install, published to npm (see `plugins/README.md`)
- `docs/`: guides, such as writing a plugin
- `resources/`: bundled binaries (signed in CI)

## Licence

MIT

The bundled code font, [Fira Code](https://github.com/tonsky/FiraCode), is under the [SIL Open Font License 1.1](apps/desktop/src/renderer/src/fonts/fira-code/LICENSE).
