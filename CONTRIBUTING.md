# Contributing

Thanks for helping. Batonstand is local-first and privacy-first: no accounts of ours, no
telemetry, no servers. GitHub and npm are the only services it talks to, and a change that adds
another needs a good reason and a discussion first.

## Set up

See [Development](README.md#development) in the README: Node from `.nvmrc`, pnpm 12, then
`pnpm install` and `pnpm dev`.

## Making a change

1. Branch from `main` and keep the change to one thing.
2. Write tests with it. Logic gets a unit test (Vitest, next to the code). Something a person
   does in the app gets an end-to-end test in `apps/desktop/e2e/`.
3. Run `pnpm check` before you push. It runs Biome, the type checks, the unit tests and the
   builds.
4. Open a pull request against `main`. It's merged by squashing, so its **title** becomes the
   commit message.

### Commit messages and pull request titles

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, in
lower case (names keep their capitals) and the imperative, such as
`fix(git): say why git couldn't be run`. The types in use are `feat`, `fix`, `docs`, `test`, `ci`,
`build`, `refactor`, `perf` and `chore`. A pull request title is at most 100 characters; a check on
every pull request enforces the form and the length.

### Changesets

A change people will notice, a feature or a fix, comes with a changeset, because releases are
made from them and not from commit messages:

```sh
pnpm changeset
```

Name `@batonstand/desktop` for anything in the app or the internal packages, pick `patch` for a
fix and `minor` for something new, and write what you'd want to read in the release notes.
Tests, CI and refactors need none. More in [`.changeset/README.md`](.changeset/README.md).

## Tests

- `pnpm test` runs the unit tests of every package.
- `pnpm test:e2e` packages the app and drives the real thing with Playwright. It opens windows,
  uses a lot of CPU and takes several minutes, so on a laptop run one file at a time:
  `pnpm --filter @batonstand/desktop test:e2e advanced-settings`. CI runs them all, in four
  parts.
- Tests never call the real Claude or GitHub. Agent runs are replayed from recordings, and
  GitHub is a local stand-in. Keep it that way: a test that spends money or needs a login won't
  be merged.
- Every setting the app reads needs a control in Settings. A test fails if one doesn't.

## Code style

Biome formats and lints (`pnpm format` fixes most of it). TypeScript is strict, and the
renderer, the main process and the backend only talk through the typed commands in
`packages/protocol`, so a new command is a schema there first. Prefer plain wording in the
interface and in comments: say what it does for the person using it.

## Plugins

Themes and extensions live in `themes/` and `plugins/`. How to write one is in
[`docs/writing-plugins.md`](docs/writing-plugins.md), and publishing, which only CI does, is in
[`plugins/README.md`](plugins/README.md).

## The website

The site at [batonstand.dev](https://www.batonstand.dev) is in its own repository,
[batonstand-website](https://github.com/jonathan-fielding/batonstand-website), and follows the
same rules: one change per pull request, Conventional Commit titles, squash merges. Its own
CONTRIBUTING.md has the commands.

## Reporting a problem

Open an issue and say what you did, what you expected and what happened. The logs are under
**Help → Logs** (open the folder, or export them). Check them for anything private before you paste
them.

For a security problem, don't open a public issue: use GitHub's private vulnerability report on
this repository's Security tab.

## Licence

By contributing you agree your work is released under the [MIT licence](LICENSE).
