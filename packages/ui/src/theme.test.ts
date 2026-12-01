import { describe, expect, it } from 'vitest'
import { applyTheme, DEFAULT_THEMES, themeVariables } from './theme.ts'

/** Enough of an element for the theme functions. */
function fakeRoot() {
  const properties = new Map<string, string>()
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      colorScheme: '',
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  }
  return { root: root as unknown as HTMLElement, properties }
}

describe('themeVariables', () => {
  it('makes a --baton-* variable for every colour', () => {
    const variables = themeVariables(DEFAULT_THEMES.dark)
    expect(variables['--baton-bg']).toBe(DEFAULT_THEMES.dark.ui.bg)
    expect(variables['--baton-diff-added-bg']).toBe(DEFAULT_THEMES.dark.diff['added-bg'])
    expect(variables['--baton-terminal-background']).toBe(DEFAULT_THEMES.dark.ui.bg)
    expect(variables['--baton-terminal-ansi-15']).toBe(DEFAULT_THEMES.dark.terminal.ansi[15])
    expect(variables['--baton-on-accent']).toBe('#ffffff')
    expect(variables).not.toHaveProperty('--baton-font-mono')
  })

  it('puts dark text on a pale accent', () => {
    const colors = { ...DEFAULT_THEMES.dark, ui: { ...DEFAULT_THEMES.dark.ui, accent: '#cba6f7' } }
    expect(themeVariables(colors)['--baton-on-accent']).toBe('#16171b')
  })
})

describe('applyTheme', () => {
  it('applies the app’s own theme when given none', () => {
    const { root, properties } = fakeRoot()
    applyTheme(root, 'light')
    expect(root.dataset.appearance).toBe('light')
    expect(root.style.colorScheme).toBe('light')
    expect(properties.get('--baton-bg')).toBe(DEFAULT_THEMES.light.ui.bg)
  })

  it('drops the last theme’s fonts', () => {
    const { root, properties } = fakeRoot()
    applyTheme(root, 'dark', { ...DEFAULT_THEMES.dark, fonts: { ui: null, mono: 'Iosevka' } })
    expect(properties.get('--baton-font-mono')).toBe(
      '"Iosevka", ui-monospace, SFMono-Regular, Menlo, monospace',
    )
    applyTheme(root, 'dark')
    expect(properties.has('--baton-font-mono')).toBe(false)
  })
})
