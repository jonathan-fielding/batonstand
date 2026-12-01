# Batonstand

A local-first desktop app that runs coding agents in parallel, each in its own git worktree, so
you can review, compare and merge their work from one place. It can be extended with plugins.

Batonstand is in early development: it's for macOS, and there's no release to download yet.

## Development

Requires Node 24.22.3 (the version bundled with Electron 45, see `.nvmrc`) and pnpm 12
(pinned in `packageManager`).

```sh
pnpm install
pnpm check      # Biome lint + format check, typecheck (tsc -b), Vitest
pnpm format     # apply Biome fixes
```

## Layout

- `apps/desktop`: Electron main, preload and renderer (electron-vite); the themes that ship
  inside the app are in `apps/desktop/themes`
- `packages/protocol`: zod command and event schemas shared by every process
- `packages/backend`: the `utilityProcess` backend
- `packages/ui`: React components
- `packages/theme-schema`: theme tokens and the theme package format
- `packages/extension-api`: the types extensions are written against
- `packages/agent-claude`, `packages/logger`: the Claude Code runner and logging
- `themes/`: official themes people can install, published to npm (see `themes/README.md`)
- `plugins/`: official plugins people can install, published to npm (see `plugins/README.md`)
- `resources/`: bundled binaries (signed in CI)

## Licence

MIT
