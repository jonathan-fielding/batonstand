# Writing a plugin

A plugin is an npm package that people install from **Settings → Find plugins**. Two kinds exist:

- a **theme**: colours for the app, the code, the terminal and diffs. Data only, no code runs;
- an **extension**: pages, commands, boards, mentions and tools for agents. It runs in its own
  process, with only the permissions it declares and the user accepts.

Every package carries the keyword `batonstand-plugin`, an `engines.batonstand` range and a
`batonstand` block in its `package.json` that says what it is. The official ones in
[`themes/`](../themes) and [`plugins/`](../plugins) are working examples.

People install plugins at their own risk, and the app checks a package before installing it
(its checksum, the registry's signature, and its provenance when it has any). Publish with
provenance so users can see where your package was built.

The registry's signature is npm's own: the app checks it against the keys at the registry's
`/-/npm/v1/keys`, on install and on update, and refuses a package whose signature is missing or
wrong. With the default registry (npmjs.org) this needs no setup. With a custom registry address
(**Settings → Plugins**), the check applies if the registry publishes keys, so it must then sign
every package with them. A registry that publishes no keys is trusted as you chose it, and only its
checksum is checked.

## A theme

Start from a folder in [`themes/`](../themes). A theme package looks like this:

```jsonc
{
  "name": "@acme/batonstand-theme-sunrise",
  "version": "1.0.0",
  "keywords": ["batonstand-plugin", "batonstand-theme"],
  "engines": { "batonstand": "^1.0.0" },
  "files": ["*.json", "docs/images/default.png"],
  "batonstand": {
    "kind": "theme",
    "themes": [
      { "id": "sunrise", "label": "Sunrise", "appearance": "light", "tokens": "./sunrise.json" }
    ]
  }
}
```

The token file groups colours under `ui`, `diff`, `terminal` and `syntax` (the exact names and
what each is for are in [`packages/theme-schema`](../packages/theme-schema/src/tokens.ts)).
`themes/dracula/dracula.json` is a complete one. The app warns about text that doesn't contrast
enough with its background, so check yours reads well. Include the licence of
whoever's palette you used.

Try it before publishing: **Settings → Find plugins → Load from folder**, choose your folder, then
pick the theme in **Settings → Appearance**. **Reload** picks up a change.

## An extension

[`packages/extension-api`](../packages/extension-api/README.md) is the reference: the
`package.json` fields, every permission, and the calls an extension gets. The Jira extension in
[`plugins/jira`](../plugins/jira) is a full example with a board, mentions and agent tools.

The short version:

1. Write it in TypeScript against `@batonstand/extension-api`, and bundle it into one file:
   packages with `dependencies` are refused.
2. Declare what it needs under `batonstand.permissions`: network addresses, secrets, workspaces,
   sessions and so on. The user sees the list before installing, and an update that asks for
   more has to be approved again.
3. Pages are sandboxed web pages with no network. They ask their extension for data.
4. Tools you give agents are asked about before each use unless you mark them `readOnly`.
5. To start work from a ticket, call `ctx.changes.start`: the app shows its own New change dialog
   filled from your ticket, so the user can spread it over several repositories or add it to a
   change that exists, and your extension moves the ticket on the change's events. See
   **Changes** in the reference.

Build it, then **Load from folder** to run it in the app and press **Reload** after each build.
**Settings → Installed plugins** has a Restart button for one that has stopped. Holding ⌥ while the app opens starts in
safe mode, with every extension and theme off, which helps if one stops the app from working.

## Publishing

1. Make the package public on npm with `repository` pointing at the public repository it's built
   from (capitals matter).
2. Publish from CI so it gets provenance: with npm's trusted publishing, or
   `npm publish --provenance` from a GitHub Actions workflow. The first release of a new name
   needs a token; after that, trusted publishing needs none.
3. Include a picture at `docs/images/default.png` (a PNG of up to 2 MB; 1360 × 850 looks right),
   and list it in `files`. **Find plugins** shows it in its gallery, with the `description` and
   `version` from your `package.json`.
4. Raise the version for each release. People are offered updates; ones that ask for no new
   permissions can install themselves.

For the official packages in this repository, publishing is the **Publish plugins** workflow, as
described in [`plugins/README.md`](../plugins/README.md).
