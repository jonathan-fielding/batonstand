import { SyntaxTheme, ThemeColor, ThemeColorsSchema } from '@batonstand/theme-schema'
import { z } from 'zod'

// A theme's tokens and package format are the schema package's, for theme authors to use too.
export * from '@batonstand/theme-schema'

/** Light or dark, or whichever macOS is set to. */
export const AppearanceMode = z.enum(['system', 'light', 'dark'])
export type AppearanceMode = z.infer<typeof AppearanceMode>

export const APPEARANCE_MODE_SETTING = 'appearance.mode'
/** The theme used while the app is light, and while it's dark: a theme's `id`. */
export const LIGHT_THEME_SETTING = 'appearance.lightTheme'
export const DARK_THEME_SETTING = 'appearance.darkTheme'

export const DEFAULT_THEME_PACKAGE = '@batonstand/theme-default'
export const DEFAULT_THEME_IDS = {
  light: `${DEFAULT_THEME_PACKAGE}/light`,
  dark: `${DEFAULT_THEME_PACKAGE}/dark`,
} as const

/** What main needs to colour the window before the page has loaded. */
export const WindowAppearance = z.object({
  mode: AppearanceMode,
  /** The chosen themes' backgrounds. */
  light: ThemeColor,
  dark: ThemeColor,
})
export type WindowAppearance = z.infer<typeof WindowAppearance>

/** An installed theme: `id` is its package's name and its own id within it. */
export const Theme = z.object({
  id: z.string(),
  label: z.string(),
  appearance: z.enum(['light', 'dark']),
  packageName: z.string(),
  /** Its package's version. */
  version: z.string(),
  builtIn: z.boolean(),
  colors: ThemeColorsSchema,
  /** Why its text may be hard to read. */
  warnings: z.array(z.string()),
})
export type Theme = z.infer<typeof Theme>

export const themeCommands = {
  /** Every installed theme, the app's own first; and what of the packages couldn't be loaded. */
  list: {
    input: z.object({}),
    output: z.object({ themes: z.array(Theme), problems: z.array(z.string()) }),
  },
  /** A theme’s code highlighting colours; null if it brings none. */
  syntax: {
    input: z.object({ id: z.string().max(300) }),
    output: z.object({ syntax: SyntaxTheme.nullable() }),
  },
}
