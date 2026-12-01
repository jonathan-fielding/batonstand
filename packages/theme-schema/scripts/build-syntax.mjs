/**
 * Writes the official themes' code highlighting files from the VS Code themes that Shiki ships
 * (each theme package's LICENSE says whose they are). Only what highlighting reads is kept.
 * Run with `pnpm --filter @batonstand/theme-schema build-themes` after updating Shiki.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const REPOSITORY = join(import.meta.dirname, '../../..')

/**
 * Theme package's folder → the file's name → Shiki's name for the theme. `apps/desktop/themes`
 * ships with the app; `themes/` is published to npm.
 */
const SOURCES = {
  'apps/desktop/themes/default': { light: 'github-light', dark: 'github-dark' },
  'apps/desktop/themes/catppuccin': { latte: 'catppuccin-latte' },
  'apps/desktop/themes/gruvbox': { dark: 'gruvbox-dark-medium', light: 'gruvbox-light-medium' },
  'apps/desktop/themes/nord': { nord: 'nord' },
  'apps/desktop/themes/tokyo-night': { 'tokyo-night': 'tokyo-night' },
  'themes/dracula': { dracula: 'dracula' },
  'themes/catppuccin-dark': {
    frappe: 'catppuccin-frappe',
    macchiato: 'catppuccin-macchiato',
    mocha: 'catppuccin-mocha',
  },
}

for (const [folder, files] of Object.entries(SOURCES)) {
  for (const [file, name] of Object.entries(files)) {
    const { default: theme } = await import(`@shikijs/themes/${name}`)
    const colors = Object.fromEntries(
      ['editor.background', 'editor.foreground']
        .filter((key) => theme.colors?.[key])
        .map((key) => [key, theme.colors[key]]),
    )
    const path = join(REPOSITORY, folder, 'syntax', `${file}.json`)
    mkdirSync(dirname(path), { recursive: true })
    const slim = { type: theme.type, colors, tokenColors: theme.tokenColors ?? theme.settings }
    writeFileSync(path, `${JSON.stringify(slim)}\n`)
    console.log(`${folder}/syntax/${file}.json from ${name}`)
  }
}
