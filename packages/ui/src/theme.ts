/**
 * Applies a theme to the page: its colours become `--baton-*` CSS variables, which
 * the stylesheet and the terminal read.
 */
import {
  type Appearance,
  DEFAULT_THEMES,
  readableOn,
  type ThemeColors,
} from '@batonstand/theme-schema'

export { type Appearance, DEFAULT_THEMES, type ThemeColors } from '@batonstand/theme-schema'

export const THEME_VARIABLE_PREFIX = '--baton-'

/** The fonts used where a theme names none, and after the one it names. */
const FONTS = {
  ui: '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
}

/** A theme's colours as CSS variables; a font only where the theme names one. */
export function themeVariables({ ui, diff, terminal, fonts }: ThemeColors): Record<string, string> {
  const named = (font: 'ui' | 'mono'): [string, string][] =>
    fonts[font] ? [[`font-${font}`, `"${fonts[font]}", ${FONTS[font]}`]] : []
  const entries: [string, string][] = [
    ...Object.entries(ui),
    // Not a theme's to set: whatever reads on its accent.
    ['on-accent', readableOn(ui.accent)],
    ...Object.entries(diff).map(([token, value]): [string, string] => [`diff-${token}`, value]),
    ['terminal-background', terminal.background],
    ['terminal-foreground', terminal.foreground],
    ['terminal-cursor', terminal.cursor],
    ...terminal.ansi.map((value, n): [string, string] => [`terminal-ansi-${n}`, value]),
    ...named('ui'),
    ...named('mono'),
  ]
  return Object.fromEntries(
    entries.map(([name, value]) => [`${THEME_VARIABLE_PREFIX}${name}`, value]),
  )
}

/**
 * Sets the variables on `root` through the CSSOM (the content security policy blocks inline
 * `<style>`), and marks the appearance with `data-appearance` and `color-scheme`. Without
 * colours, the app's own theme for that appearance.
 */
export function applyTheme(
  root: HTMLElement,
  appearance: Appearance,
  colors: ThemeColors = DEFAULT_THEMES[appearance],
): void {
  // A font the last theme named mustn't outlast it.
  for (const font of Object.keys(FONTS)) {
    root.style.removeProperty(`${THEME_VARIABLE_PREFIX}font-${font}`)
  }
  for (const [name, value] of Object.entries(themeVariables(colors))) {
    root.style.setProperty(name, value)
  }
  root.style.colorScheme = appearance
  root.dataset.appearance = appearance
}
