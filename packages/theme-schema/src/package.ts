import { z } from 'zod'
import {
  ANSI_COLORS,
  type Appearance,
  DEFAULT_THEMES,
  DIFF_TOKENS,
  TERMINAL_TOKENS,
  type ThemeColors,
  TOKEN_ALIASES,
  UI_TOKENS,
} from './tokens.ts'

/**
 * A theme package: an npm package whose `package.json` lists themes, each a
 * JSON file of tokens. Themes are data: colours are hex values and fonts are names, so nothing
 * in a theme can load anything or run.
 */

export const ThemeColor = z.string().regex(/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)

/** The name of a font installed on this Mac. */
export const FontName = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u)

/** A file inside the package. */
const PackagePath = z
  .string()
  .min(1)
  .max(200)
  .refine((path) => !path.startsWith('/') && !path.split(/[/\\]/).includes('..'), {
    message: 'must be a file inside the package',
  })

export const ThemeEntry = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  label: z.string().trim().min(1).max(60),
  appearance: z.enum(['light', 'dark']),
  tokens: PackagePath,
})
export type ThemeEntry = z.infer<typeof ThemeEntry>

export const ThemePackage = z.object({
  name: z.string().min(1).max(214),
  version: z.string().min(1).max(64),
  batonstand: z.object({
    kind: z.literal('theme'),
    themes: z.array(ThemeEntry).min(1).max(50),
  }),
})
export type ThemePackage = z.infer<typeof ThemePackage>

/** A code highlighting theme in the TextMate form that Shiki and VS Code use. */
export const SyntaxTheme = z
  .looseObject({
    colors: z.record(z.string(), z.string()).optional(),
    tokenColors: z.array(z.looseObject({})).optional(),
    settings: z.array(z.looseObject({})).optional(),
  })
  .refine((theme) => theme.tokenColors || theme.settings, {
    message: 'has no tokenColors',
  })
export type SyntaxTheme = z.infer<typeof SyntaxTheme>

/** Every token settled, as the app passes a theme around. */
export const ThemeColorsSchema: z.ZodType<ThemeColors> = z.object({
  ui: z.record(z.enum(UI_TOKENS), ThemeColor),
  diff: z.record(z.enum(DIFF_TOKENS), ThemeColor),
  terminal: z.object({
    background: ThemeColor,
    foreground: ThemeColor,
    cursor: ThemeColor,
    ansi: z.array(ThemeColor).length(ANSI_COLORS.length),
  }),
  fonts: z.object({ ui: FontName.nullable(), mono: FontName.nullable() }),
})

type Group = Record<string, unknown>

const group = (value: unknown): Group =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Group) : {}

export interface ResolvedTheme {
  colors: ThemeColors
  /** The path of the code highlighting theme, if the theme brings one. */
  syntax: string | undefined
  /** What in the tokens file couldn't be used. */
  problems: string[]
}

/**
 * The colours of a tokens file. A token it leaves out takes the theme's nearest colour (the
 * terminal and diffs follow its `ui`), and otherwise the app's own light or dark value. Names
 * the app doesn't know are ignored, so a theme made for a newer app still loads.
 */
export function resolveTheme(
  appearance: Appearance,
  file: unknown,
  aliases = TOKEN_ALIASES,
): ResolvedTheme {
  const problems: string[] = []
  const raw = group(file)
  if (file !== raw) problems.push('the tokens file isn’t a JSON object')
  const fallback = DEFAULT_THEMES[appearance]

  /** The valid values of a group's tokens, under their present names. */
  const read = (name: 'ui' | 'diff' | 'terminal', tokens: readonly string[]) => {
    const values = group(raw[name])
    const former = Object.entries(aliases[name] ?? {})
    const found: Record<string, string> = {}
    for (const token of tokens) {
      const old = former.find(([from, to]) => to === token && values[from] !== undefined)?.[0]
      const value = values[token] ?? (old === undefined ? undefined : values[old])
      if (value === undefined) continue
      const color = ThemeColor.safeParse(value)
      if (color.success) found[token] = color.data
      else problems.push(`${name}.${token} isn’t a hex colour`)
    }
    return found
  }

  const own = read('ui', UI_TOKENS)
  const ui = { ...fallback.ui, ...own }
  /** A diff line's background, from the theme's own status colour. */
  const wash = (color: string | undefined) =>
    color?.length === 7 ? { value: `${color}26` } : undefined
  const diff = read('diff', DIFF_TOKENS)
  const terminal = read('terminal', TERMINAL_TOKENS)

  const given = group(raw.terminal).ansi
  if (given !== undefined && !Array.isArray(given)) problems.push('terminal.ansi isn’t a list')
  const ansi = fallback.terminal.ansi.map((color, n) => {
    const value = Array.isArray(given) ? given[n] : undefined
    if (value === undefined) return color
    const parsed = ThemeColor.safeParse(value)
    if (!parsed.success) problems.push(`terminal.ansi[${n}] isn’t a hex colour`)
    return parsed.success ? parsed.data : color
  })

  const font = (name: 'ui' | 'mono') => {
    const value = group(raw.fonts)[name]
    if (value === undefined || value === null) return null
    const parsed = FontName.safeParse(value)
    if (!parsed.success) problems.push(`fonts.${name} isn’t a font’s name`)
    return parsed.success ? parsed.data : null
  }

  const syntax = PackagePath.safeParse(raw.syntax)
  if (raw.syntax !== undefined && !syntax.success) {
    problems.push('syntax must be a file inside the package')
  }

  return {
    colors: {
      ui,
      diff: {
        'added-bg': diff['added-bg'] ?? wash(own.success)?.value ?? fallback.diff['added-bg'],
        'removed-bg': diff['removed-bg'] ?? wash(own.danger)?.value ?? fallback.diff['removed-bg'],
        'added-fg': diff['added-fg'] ?? ui.success,
        'removed-fg': diff['removed-fg'] ?? ui.danger,
      },
      terminal: {
        background: terminal.background ?? ui.bg,
        foreground: terminal.foreground ?? ui.fg,
        cursor: terminal.cursor ?? terminal.foreground ?? ui.fg,
        ansi,
      },
      fonts: { ui: font('ui'), mono: font('mono') },
    },
    syntax: syntax.success ? syntax.data : undefined,
    problems,
  }
}
