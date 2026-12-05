import type { ThemeColors } from './tokens.ts'

/** Contrast between a theme's colours (WCAG 2), for warning about text that's hard to read. */

type Rgba = [number, number, number, number]

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`. */
function parse(color: string): Rgba {
  const hex = color.slice(1)
  const long = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex
  const part = (at: number) => Number.parseInt(long.slice(at, at + 2), 16)
  return [part(0), part(2), part(4), long.length === 8 ? part(6) / 255 : 1]
}

/** `color` as it looks on top of `under`. */
function over(color: Rgba, under: Rgba): Rgba {
  const mix = (n: 0 | 1 | 2) => color[n] * color[3] + under[n] * (1 - color[3])
  return [mix(0), mix(1), mix(2), 1]
}

function luminance([r, g, b]: Rgba): number {
  const linear = (value: number) => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** How far apart `text` and the `background` it's on are: 1 (the same) to 21. */
export function contrastRatio(text: string, background: string): number {
  // A see-through background is taken to be on white.
  const under = over(parse(background), [255, 255, 255, 1])
  const [a, b] = [luminance(over(parse(text), under)), luminance(under)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** The least contrast text should have. */
export const MIN_CONTRAST = 4.5

/** What's hard to read in a theme, in words; empty when its key text is clear enough. */
export function contrastWarnings({ ui, terminal }: ThemeColors): string[] {
  const pairs: [string, string, string][] = [
    ['Text', ui.fg, ui.bg],
    ['Text on panels', ui.fg, ui['bg-elevated']],
    ['Muted text', ui['fg-muted'], ui.bg],
    ['Terminal text', terminal.foreground, terminal.background],
  ]
  return pairs.flatMap(([name, text, background]) => {
    const ratio = contrastRatio(text, background)
    // Rounded down, so a warning never reads as the minimum itself.
    const shown = (Math.floor(ratio * 10) / 10).toFixed(1)
    return ratio < MIN_CONTRAST ? [`${name} has a contrast of ${shown}:1`] : []
  })
}

/**
 * The colour for text on a button filled with `color`: white where it's clear enough, else
 * whichever of white and near-black stands out more.
 */
export function readableOn(color: string): string {
  const white = contrastRatio('#ffffff', color)
  return white >= MIN_CONTRAST || white >= contrastRatio('#16171b', color) ? '#ffffff' : '#16171b'
}
