# Official plugins

Each folder here is an npm package that people install in Batonstand, named
`@batonstand/<folder>`. How an extension is put together:
[`packages/extension-api`](../packages/extension-api/README.md). Official themes are in
[`../themes/`](../themes/README.md).

| Package                                                    | What it is                                      |
| ---------------------------------------------------------- | ----------------------------------------------- |
| [`@batonstand/jira`](jira/README.md)                       | Jira: a board, and tickets for Claude           |
| [`@batonstand/github-projects`](github-projects/README.md) | GitHub Projects: a board, and issues for Claude |
| [`@batonstand/analytics`](analytics/README.md)             | Usage: how you use Batonstand, on your Mac only |

Each package, themes too, has a picture of itself at `docs/images/default.png`, published with
it.

## Developing an extension

Build it into a single file (`build` in its `package.json`; see `jira/vite.config.ts`), then in
Batonstand open **Settings → Plugins → Load from folder** and choose its folder. After a change,
build again and press **Reload**.

## Commands

These cover both `themes/` and `plugins/`.

```sh
pnpm plugins:check         # pack each package and install it through the app's own checks
pnpm plugins:publish:dry   # list the versions npm doesn't have, and what each would hold
```

`pnpm check` runs the checks as well.

## Releasing

Publishing is done only by the **Publish plugins** workflow, so every release has provenance.
npm gives provenance only to what a public repository builds, and each package's
`repository.url` has to name that repository, matching its capitals.

### Once

Create the `batonstand` organisation on npmjs.com (free for public packages), with two-factor
authentication on your account.

### A package's first release

npm can't trust a workflow to publish a package it doesn't have yet, so the first release uses a
token:

1. On npmjs.com, make a granular access token that may publish to `@batonstand`, expiring soon.
   Add it to the repository as the Actions secret `NPM_TOKEN`.
2. Run **Publish plugins** by hand with **first release** ticked.
3. For each new package: Settings → Trusted publisher → GitHub Actions, with the repository and
   the workflow `publish-plugins.yml`. Complete a publish with it within two days, or npm drops
   the setting and you add it again. Then set Publishing access to require two-factor
   authentication and disallow tokens.
4. Delete the token and the secret.

### Later releases

1. Raise `version` in the package's `package.json`, and merge to `main`.
2. The workflow stages the new version with no token.
3. Approve it on npmjs.com (or `npm stage list`, then `npm stage approve <id>`). It's published
   then.

A version already staged and not yet approved makes a second run fail: approve or reject it
first.
