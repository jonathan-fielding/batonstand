import { ANSI_COLORS, type Appearance, type AppearanceMode, type Theme } from '@batonstand/protocol'
import { CodeBlock } from '@batonstand/ui/transcript'
import { Check, TriangleAlert } from 'lucide-react'
import { useSetSetting } from './settings.ts'
import { SIDEBAR_LAYOUT_SETTING, type SidebarLayout, useSidebarLayout } from './sidebar-data.ts'
import { themeFor, useThemeChoice, useThemes } from './themes.ts'

const MODES: [AppearanceMode, string][] = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
]

const SAMPLE = `// Counts the files a workspace changed.
export function changed(files: Change[]): number {
  return files.filter((file) => file.status !== 'same').length
}`

/** A theme to choose, drawn in its own colours. */
function ThemeCard({
  theme,
  chosen,
  onChoose,
}: {
  theme: Theme
  chosen: boolean
  onChoose: () => void
}) {
  const { ui } = theme.colors
  const hard = theme.warnings.join('. ')
  return (
    <label
      title={hard || undefined}
      className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border p-1.5 has-checked:border-accent has-checked:ring-1 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-accent"
    >
      <input
        type="radio"
        name={`${theme.appearance}-theme`}
        aria-label={theme.label}
        checked={chosen}
        onChange={onChoose}
        className="sr-only"
      />
      <span
        aria-hidden
        className="flex h-16 flex-col justify-between rounded-md border p-2"
        style={{ background: ui.bg, borderColor: ui.border, color: ui.fg }}
      >
        <span className="flex items-baseline gap-2">
          <span className="text-lg leading-none font-semibold">Aa</span>
          <span className="text-xs" style={{ color: ui['fg-muted'] }}>
            Muted
          </span>
        </span>
        <span className="flex gap-1">
          {[ui.accent, ui.success, ui.warning, ui.danger].map((color, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two may be the same colour
            <span key={n} className="size-3 rounded-full" style={{ background: color }} />
          ))}
        </span>
      </span>
      <span className="flex items-center gap-1.5 px-0.5 text-sm">
        <span
          className="min-w-0 flex-1 truncate"
          title={theme.builtIn ? undefined : `From ${theme.packageName}`}
        >
          {theme.label}
        </span>
        {hard && (
          <TriangleAlert
            role="img"
            aria-label={`Hard to read: ${hard}`}
            className="size-3.5 shrink-0 text-warning"
          />
        )}
        {chosen && <Check className="size-3.5 shrink-0 text-accent" aria-hidden />}
      </span>
    </label>
  )
}

const SECTIONS: Record<Appearance, [string, string]> = {
  light: ['Light theme', 'Used while the app is light.'],
  dark: ['Dark theme', 'Used while the app is dark.'],
}

const LAYOUTS: [SidebarLayout, string][] = [
  ['workspaces', 'Workspaces'],
  ['groups', 'Groups'],
]

/** How the sidebar is organised. */
function SidebarLayoutChoice() {
  const layout = useSidebarLayout()
  const setLayout = useSetSetting(SIDEBAR_LAYOUT_SETTING)
  return (
    <div className="flex flex-wrap items-center gap-6 border-b border-border py-4">
      <div className="min-w-48 flex-1">
        <h3 className="text-sm font-medium">Sidebar layout</h3>
        <p className="mt-1 text-sm text-fg-muted">
          Workspaces: pinned workspaces and sections, then workspaces by repository. Groups: your
          own groups of repositories, each with its workspaces.
        </p>
      </div>
      <fieldset className="flex rounded-md border border-border p-0.5">
        <legend className="sr-only">Sidebar layout</legend>
        {LAYOUTS.map(([value, name]) => (
          <label
            key={value}
            className="cursor-pointer rounded px-3 py-0.5 text-sm text-fg-muted has-checked:bg-accent/15 has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-accent"
          >
            <input
              type="radio"
              name="sidebar-layout"
              checked={layout === value}
              onChange={() => setLayout.mutate(value)}
              className="sr-only"
            />
            {name}
          </label>
        ))}
      </fieldset>
    </div>
  )
}

/** Personal → Appearance. */
export function AppearancePage() {
  const choice = useThemeChoice()
  const list = useThemes()
  const themes = list.data?.themes ?? []
  return (
    <>
      <div className="flex flex-wrap items-center gap-6 border-b border-border py-4">
        <div className="min-w-48 flex-1">
          <h3 className="text-sm font-medium">Theme</h3>
          <p className="mt-1 text-sm text-fg-muted">Light, dark, or whichever macOS is set to.</p>
        </div>
        <fieldset className="flex rounded-md border border-border p-0.5">
          <legend className="sr-only">Light or dark</legend>
          {MODES.map(([mode, name]) => (
            <label
              key={mode}
              className="cursor-pointer rounded px-3 py-0.5 text-sm text-fg-muted has-checked:bg-accent/15 has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-accent"
            >
              <input
                type="radio"
                name="appearance-mode"
                checked={choice.mode === mode}
                onChange={() => choice.setMode(mode)}
                className="sr-only"
              />
              {name}
            </label>
          ))}
        </fieldset>
      </div>
      <SidebarLayoutChoice />
      {list.error && (
        <p role="alert" className="py-4 text-sm text-danger">
          {list.error.message}
        </p>
      )}
      {(['light', 'dark'] as const).map((appearance) => {
        const [title, description] = SECTIONS[appearance]
        const chosen = themeFor(themes, appearance, choice.ids[appearance])
        return (
          <div key={appearance} className="border-b border-border py-4">
            <fieldset>
              <legend className="text-sm font-medium">{title}</legend>
              <p className="mt-1 text-sm text-fg-muted">{description}</p>
              <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
                {themes
                  .filter((theme) => theme.appearance === appearance)
                  .map((theme) => (
                    <ThemeCard
                      key={theme.id}
                      theme={theme}
                      chosen={theme.id === chosen?.id}
                      onChoose={() => choice.setTheme(appearance, theme.id)}
                    />
                  ))}
              </div>
            </fieldset>
          </div>
        )
      })}
      <div className="py-4">
        <h3 className="text-sm font-medium">Preview</h3>
        <p className="mt-1 text-sm text-fg-muted">Code and the terminal’s colours, as now.</p>
        <div data-testid="theme-preview" className="mt-3 flex flex-col gap-2">
          <CodeBlock
            code={SAMPLE}
            language="typescript"
            className="rounded-md border border-border bg-bg-elevated p-3 select-text"
          />
          <div
            role="img"
            aria-label="The terminal’s colours"
            className="grid grid-cols-8 gap-1 rounded-md border border-border bg-(--baton-terminal-background) p-3"
          >
            {ANSI_COLORS.map((name, n) => (
              <span
                key={name}
                className="h-4 rounded-sm"
                style={{ background: `var(--baton-terminal-ansi-${n})` }}
              />
            ))}
          </div>
        </div>
      </div>
      {list.data && list.data.problems.length > 0 && (
        <div role="alert" className="text-sm text-fg-muted">
          <h3 className="font-medium text-warning">Some themes have problems</h3>
          <ul className="mt-1 select-text">
            {list.data.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
