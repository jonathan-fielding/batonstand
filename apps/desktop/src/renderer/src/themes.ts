import {
  APPEARANCE_MODE_SETTING,
  type Appearance,
  AppearanceMode,
  DARK_THEME_SETTING,
  DEFAULT_THEME_IDS,
  DEFAULT_THEMES,
  LIGHT_THEME_SETTING,
  type Theme,
  type ThemeColors,
  ThemeColorsSchema,
  unwrap,
} from '@batonstand/protocol'
import { applyTheme } from '@batonstand/ui'
import { type CodeTheme, GITHUB_CODE_THEMES, setCodeTheme } from '@batonstand/ui/transcript'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { useSetSetting, useSetting } from './settings.ts'

/** The theme chosen for one appearance, with what's needed to apply it. */
interface Chosen {
  id: string
  /** Its package's version: another brings other code colours. */
  version?: string
  colors: ThemeColors
}

const ChosenSchema = z.object({ id: z.string(), colors: ThemeColorsSchema })
const Remembered = z.object({ mode: AppearanceMode, light: ChosenSchema, dark: ChosenSchema })
type Remembered = z.infer<typeof Remembered>

/** The last themes applied, so the page starts in them before the backend has answered. */
const REMEMBERED = 'baton.theme'

function remembered(): Remembered | undefined {
  try {
    return Remembered.parse(JSON.parse(localStorage.getItem(REMEMBERED) ?? ''))
  } catch {
    return undefined
  }
}

const OWN: Record<Appearance, Chosen> = {
  light: { id: DEFAULT_THEME_IDS.light, colors: DEFAULT_THEMES.light },
  dark: { id: DEFAULT_THEME_IDS.dark, colors: DEFAULT_THEMES.dark },
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

const appearanceFor = (mode: AppearanceMode, systemDark: boolean): Appearance =>
  mode === 'system' ? (systemDark ? 'dark' : 'light') : mode

/** Applies the remembered theme, or the app's own. Once, before anything is drawn. */
export function startTheme(): void {
  const last = remembered()
  const appearance = appearanceFor(last?.mode ?? 'system', darkQuery().matches)
  applyTheme(document.documentElement, appearance, last?.[appearance].colors)
  // Until the theme's own code colours arrive, ones that suit its appearance.
  setCodeTheme(appearance, GITHUB_CODE_THEMES[appearance])
}

function useSystemDark(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = darkQuery()
      query.addEventListener('change', changed)
      return () => query.removeEventListener('change', changed)
    },
    () => darkQuery().matches,
  )
}

/** Every installed theme. */
export function useThemes() {
  return useQuery({
    queryKey: ['themes'],
    queryFn: async () => unwrap(await window.api.invoke('themes.list', {})),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * The theme a setting names for an appearance: the app's own if it names none, or one that
 * isn't installed or is for the other appearance.
 */
export function themeFor(themes: readonly Theme[], appearance: Appearance, id: unknown) {
  const fits = (wanted: unknown) =>
    themes.find((theme) => theme.id === wanted && theme.appearance === appearance)
  return fits(id) ?? fits(DEFAULT_THEME_IDS[appearance])
}

const SETTINGS = { light: LIGHT_THEME_SETTING, dark: DARK_THEME_SETTING }

/**
 * Keeps the page in the chosen theme: its colours, its code highlighting, and light or dark as
 * set (or as macOS is). Once, at the top.
 */
export function useAppliedTheme(): void {
  const [last] = useState(remembered)
  const mode = useSetting(APPEARANCE_MODE_SETTING)
  const light = useSetting(LIGHT_THEME_SETTING)
  const dark = useSetting(DARK_THEME_SETTING)
  const themes = useThemes().data?.themes
  const systemDark = useSystemDark()

  const shownMode =
    mode.data === undefined
      ? (last?.mode ?? 'system')
      : AppearanceMode.catch('system').parse(mode.data)
  const appearance = appearanceFor(shownMode, systemDark)
  const known = themes !== undefined && mode.data !== undefined
  const choose = (of: Appearance, id: unknown): Chosen =>
    (id === undefined || !themes ? undefined : themeFor(themes, of, id)) ?? last?.[of] ?? OWN[of]
  const chosen = { light: choose('light', light.data), dark: choose('dark', dark.data) }
  const { id, version, colors } = chosen[appearance]
  const codeId = `${id}@${version}`

  useLayoutEffect(() => {
    applyTheme(document.documentElement, appearance, colors)
    document.documentElement.dataset.theme = id
  }, [appearance, id, colors])

  const syntax = useQuery({
    queryKey: ['themes', 'syntax', codeId],
    queryFn: async () => unwrap(await window.api.invoke('themes.syntax', { id })).syntax,
    staleTime: Number.POSITIVE_INFINITY,
    enabled: themes !== undefined,
  })
  useEffect(() => {
    if (syntax.data === undefined) return
    if (syntax.data === null) setCodeTheme(appearance, GITHUB_CODE_THEMES[appearance])
    else setCodeTheme(codeId, { type: appearance, ...syntax.data } as CodeTheme)
  }, [codeId, appearance, syntax.data])

  const ready = known && light.data !== undefined && dark.data !== undefined
  const kept = JSON.stringify({ mode: shownMode, light: chosen.light, dark: chosen.dark })
  useEffect(() => {
    if (!ready) return
    const now = Remembered.parse(JSON.parse(kept))
    window.api.setAppearance({
      mode: now.mode,
      light: now.light.colors.ui.bg,
      dark: now.dark.colors.ui.bg,
    })
    // Parsed, so only what's applied is kept, not what else a theme came with.
    localStorage.setItem(REMEMBERED, JSON.stringify(now))
  }, [ready, kept])
}

/** Chooses light, dark or the system's, and a theme for each. */
export function useThemeChoice() {
  const mode = useSetting(APPEARANCE_MODE_SETTING)
  const light = useSetting(SETTINGS.light)
  const dark = useSetting(SETTINGS.dark)
  const setMode = useSetSetting(APPEARANCE_MODE_SETTING)
  const setLight = useSetSetting(SETTINGS.light)
  const setDark = useSetSetting(SETTINGS.dark)
  const systemDark = useSystemDark()
  const shownMode = AppearanceMode.catch('system').parse(mode.data)
  return {
    /** Light or dark, as the app is now. */
    appearance: appearanceFor(shownMode, systemDark),
    ids: { light: light.data, dark: dark.data },
    /** Uses a theme now: the app goes light or dark to suit it. */
    choose: (theme: Theme) => {
      ;(theme.appearance === 'light' ? setLight : setDark).mutate(theme.id)
      setMode.mutate(theme.appearance)
    },
    /** Light if it's dark now, and dark if it's light. */
    toggle: () =>
      setMode.mutate(document.documentElement.dataset.appearance === 'dark' ? 'light' : 'dark'),
  }
}
