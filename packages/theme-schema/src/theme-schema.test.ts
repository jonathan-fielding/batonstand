import { describe, expect, it } from 'vitest'
import { contrastRatio, contrastWarnings, readableOn } from './contrast.ts'
import { resolveTheme, ThemeColorsSchema, ThemePackage } from './package.ts'
import { DEFAULT_THEMES } from './tokens.ts'

describe('resolveTheme', () => {
  it('is the app’s own theme for an empty file', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const { colors, problems } = resolveTheme(appearance, {})
      expect(colors).toEqual(DEFAULT_THEMES[appearance])
      expect(problems).toEqual([])
      expect(ThemeColorsSchema.parse(colors)).toEqual(colors)
    }
  })

  it('has the terminal and diffs follow the theme’s own colours where they say nothing', () => {
    const { colors } = resolveTheme('dark', {
      ui: { bg: '#000000', fg: '#eeeeee', success: '#00ff00' },
      terminal: { ansi: ['#010101'] },
    })
    expect(colors.terminal.background).toBe('#000000')
    expect(colors.terminal.cursor).toBe('#eeeeee')
    expect(colors.terminal.ansi[0]).toBe('#010101')
    expect(colors.terminal.ansi[1]).toBe(DEFAULT_THEMES.dark.terminal.ansi[1])
    expect(colors.diff['added-fg']).toBe('#00ff00')
    expect(colors.diff['added-bg']).toBe('#00ff0026')
    expect(colors.diff['removed-bg']).toBe(DEFAULT_THEMES.dark.diff['removed-bg'])
  })

  it('ignores tokens it doesn’t know, and reads renamed ones by their old names', () => {
    const file = { ui: { sparkle: '#fff', background: '#101010' } }
    expect(resolveTheme('dark', file).problems).toEqual([])
    const aliases = { ui: { background: 'bg' } }
    expect(resolveTheme('dark', file, aliases).colors.ui.bg).toBe('#101010')
    expect(
      resolveTheme('dark', { ui: { background: '#101010', bg: '#202020' } }, aliases).colors.ui.bg,
    ).toBe('#202020')
  })

  it('says what it can’t use', () => {
    expect(resolveTheme('light', 'nonsense').problems).toEqual([
      'the tokens file isn’t a JSON object',
    ])
    const { problems, syntax } = resolveTheme('light', {
      ui: { bg: 'red' },
      terminal: { ansi: 'all of them' },
      syntax: '/etc/passwd',
    })
    expect(problems).toEqual([
      'ui.bg isn’t a hex colour',
      'terminal.ansi isn’t a list',
      'syntax must be a file inside the package',
    ])
    expect(syntax).toBeUndefined()
  })
})

describe('ThemePackage', () => {
  const entry = { id: 'a', label: 'A', appearance: 'dark', tokens: './a.json' }
  const parse = (themes: unknown[]) =>
    ThemePackage.safeParse({
      name: 'x',
      version: '1.0.0',
      batonstand: { kind: 'theme', themes },
    }).success

  it('takes themes whose files are inside it', () => {
    expect(parse([entry])).toBe(true)
    expect(parse([{ ...entry, tokens: 'dir/../../a.json' }])).toBe(false)
    expect(parse([{ ...entry, id: 'a/b' }])).toBe(false)
    expect(parse([])).toBe(false)
  })
})

describe('contrast', () => {
  it('measures as WCAG does', () => {
    expect(contrastRatio('#000', '#ffffff')).toBeCloseTo(21)
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 1)
    // Half-transparent black on white is a mid grey.
    expect(contrastRatio('#00000080', '#ffffff')).toBeCloseTo(3.98, 1)
  })

  it('warns about text that’s hard to read', () => {
    expect(contrastWarnings(DEFAULT_THEMES.light)).toEqual([])
    const faint = resolveTheme('light', { ui: { 'fg-muted': '#bbbbbb' } }).colors
    expect(contrastWarnings(faint)).toEqual(['Muted text has a contrast of 1.9:1'])
  })

  it('chooses text for a filled button', () => {
    expect(readableOn('#2f6bec')).toBe('#ffffff')
    expect(readableOn('#88c0d0')).toBe('#16171b')
    // White would reach only 2.7:1 here.
    expect(readableOn('#6e9bff')).toBe('#16171b')
  })
})
