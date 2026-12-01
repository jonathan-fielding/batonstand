import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_THEME_IDS, DEFAULT_THEMES } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createThemeService } from './service.ts'

const BUILT_IN = join(import.meta.dirname, '../../../../apps/desktop/themes')

describe('the built-in themes', () => {
  const service = createThemeService(BUILT_IN)

  it('all load, the app’s own first, with nothing wrong with them', async () => {
    const { themes, problems } = await service.list()
    expect(problems).toEqual([])
    expect(themes.map((t) => t.label)).toEqual([
      'Batonstand Light',
      'Batonstand Dark',
      'Catppuccin Latte',
      'Gruvbox Dark',
      'Gruvbox Light',
      'Nord',
      'Tokyo Night',
    ])
    expect(themes.every((t) => t.builtIn)).toBe(true)
  })

  it('have text that can be read', async () => {
    const { themes } = await service.list()
    expect(themes.flatMap((t) => t.warnings.map((w) => `${t.label}: ${w}`))).toEqual([])
  })

  it('each bring their code colours', async () => {
    const { themes } = await service.list()
    for (const theme of themes) {
      const { syntax } = await service.syntax(theme.id)
      expect(syntax?.tokenColors?.length, theme.id).toBeGreaterThan(10)
    }
  })

  it('give the same colours in the default package as the app falls back to', async () => {
    const { themes } = await service.list()
    for (const appearance of ['light', 'dark'] as const) {
      const theme = themes.find((t) => t.id === DEFAULT_THEME_IDS[appearance])
      expect(theme?.colors).toEqual(DEFAULT_THEMES[appearance])
    }
  })
})

describe('a theme package', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'baton-themes-'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const write = (path: string, value: unknown) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const manifest = (themes: { id: string; tokens: string }[]) => ({
    name: 'my-theme',
    version: '1.0.0',
    batonstand: {
      kind: 'theme',
      themes: themes.map((t) => ({ ...t, label: t.id, appearance: 'dark' })),
    },
  })

  it('keeps what it can of a theme with mistakes in it', async () => {
    write('packages/mine/package.json', manifest([{ id: 'one', tokens: './one.json' }]))
    write('packages/mine/one.json', {
      ui: { bg: '#000000', accent: 'url(https://example.invalid)' },
      fonts: { mono: 'x"; }' },
    })
    const { themes, problems } = await createThemeService(join(root, 'packages')).list()
    expect(themes[0]?.colors.ui.bg).toBe('#000000')
    expect(themes[0]?.colors.ui.accent).toBe(DEFAULT_THEMES.dark.ui.accent)
    expect(themes[0]?.colors.fonts.mono).toBeNull()
    expect(problems).toEqual([
      'my-theme/one: ui.accent isn’t a hex colour',
      'my-theme/one: fonts.mono isn’t a font’s name',
    ])
  })

  it('reads nothing outside its folder', async () => {
    write('secret.json', { ui: { bg: '#123456' } })
    write('packages/climbs/package.json', manifest([{ id: 'one', tokens: '../../secret.json' }]))
    write('packages/links/package.json', manifest([{ id: 'two', tokens: './two.json' }]))
    symlinkSync(join(root, 'secret.json'), join(root, 'packages/links/two.json'))
    const { themes, problems } = await createThemeService(join(root, 'packages')).list()
    expect(themes).toEqual([])
    expect(problems.sort()).toEqual([
      'climbs: its package.json doesn’t describe themes',
      'my-theme/two: ./two.json is outside the package',
    ])
  })

  it('goes without code colours that can’t be read', async () => {
    write('packages/mine/package.json', manifest([{ id: 'one', tokens: './one.json' }]))
    write('packages/mine/one.json', { syntax: './syntax.json' })
    write('packages/mine/syntax.json', 'not json')
    const service = createThemeService(join(root, 'packages'))
    expect((await service.list()).themes).toHaveLength(1)
    expect(await service.syntax('my-theme/one')).toEqual({ syntax: null })
    expect(await service.syntax('nobody/none')).toEqual({ syntax: null })
  })
})
