# Official themes

Each folder here is an npm package that people install in Batonstand (**Settings → Plugins**),
named `@batonstand/theme-<folder>`. The default themes, which ship inside the app, are in
`../apps/desktop/themes/` and aren't published.

| Package                             | What it is                          |
| ----------------------------------- | ----------------------------------- |
| `@batonstand/theme-dracula`         | Dracula                             |
| `@batonstand/theme-catppuccin-dark` | Catppuccin Frappé, Macchiato, Mocha |
| `@batonstand/theme-matcha`          | Matcha: light, greens               |
| `@batonstand/theme-blossom`         | Blossom: light, pinks               |
| `@batonstand/theme-cotton-candy`    | Cotton Candy: light, pastels        |

## Adding a theme

1. Copy a theme's folder, and change `package.json`: the name must be
   `@batonstand/theme-<folder>`, and `repository.directory` `themes/<folder>`.
2. Write a token file for each theme (the tokens: `packages/theme-schema`). Include the
   `LICENSE` of whoever's colours they are.
3. For code colours from a theme that Shiki ships, add it to
   `packages/theme-schema/scripts/build-syntax.mjs` and run
   `pnpm --filter @batonstand/theme-schema build-themes`.
4. Add a screenshot of it as `docs/images/default.png`, list that in `files`, and show it in the
   theme's README.
5. Add it to the table above, and run `pnpm plugins:check`.

To publish, see [Releasing](../plugins/README.md#releasing).
