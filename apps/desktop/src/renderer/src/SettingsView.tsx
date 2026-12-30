import { ENVIRONMENT_SETTING } from '@batonstand/protocol'
import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AppearancePage } from './AppearanceSettings.tsx'
import { EnvironmentEditor } from './EnvironmentEditor.tsx'
import { McpSettingsPage } from './McpSettings.tsx'
import { FindPluginsPage, InstalledPluginsPage, PluginOptionsPage } from './PluginsSettings.tsx'
import { ShortcutsPage } from './ShortcutsPage.tsx'
import { useSelection } from './selection.ts'
import { AdvancedPage } from './settings/AdvancedPage.tsx'
import { ArtifactsSettingsPage } from './settings/ArtifactsSettingsPage.tsx'
import { ChatPage } from './settings/ChatPage.tsx'
import { ClaudeCodePage } from './settings/ClaudeCodePage.tsx'
import { CopilotPage } from './settings/CopilotPage.tsx'
import { GitHubPage } from './settings/GitHubPage.tsx'
import { GitPage } from './settings/GitPage.tsx'
import { NotificationsPage } from './settings/NotificationsPage.tsx'
import { GROUPS, PAGES, type PageId } from './settings/pages.tsx'
import { RepositoriesPage } from './settings/RepositoriesPage.tsx'
import { UpdatesPage } from './settings/UpdatesPage.tsx'
import { pageMatches } from './settings-search.ts'
import { PAGE_TITLE } from './ui.tsx'

/** Settings: a tab list on the left and the page on the right. */
export function SettingsView({ page }: { page: PageId }) {
  const select = useSelection((state) => state.select)
  const current = PAGES.find((p) => p.id === page)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const found = query.trim() === '' ? undefined : PAGES.filter((p) => pageMatches(p, query))
  // ⌘F searches the settings, as it searches a chat or a page elsewhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label="Settings"
        className="flex w-52 shrink-0 flex-col gap-6 overflow-y-auto border-r border-border px-2 pt-1 pb-6"
      >
        <div className="relative px-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-fg-muted"
            aria-hidden
          />
          <input
            ref={search}
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('')
              if (event.key === 'Enter' && found?.[0]) {
                select({ kind: 'settings', id: found[0].id })
              }
            }}
            className="w-full rounded-lg border border-border bg-bg-elevated py-1.5 pr-2 pl-8 text-sm select-text"
          />
        </div>
        {found ? (
          <ul aria-label="Matching settings" className="flex flex-col gap-0.5">
            {found.length === 0 && <li className="px-3 text-sm text-fg-muted">Nothing matches.</li>}
            {found.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item.id === page ? 'page' : undefined}
                  onClick={() => select({ kind: 'settings', id: item.id })}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm ${item.id === page ? 'bg-accent/15 text-fg' : 'text-fg/80 hover:bg-fg/5 hover:text-fg'}`}
                >
                  <item.icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                  {item.title}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          GROUPS.map((group) => (
            <div key={group.title}>
              {/* Lines up with the icons below it. */}
              <h2 className="px-3 pb-2 text-xs font-medium text-fg-muted">{group.title}</h2>
              <ul className="flex flex-col gap-0.5">
                {group.pages.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-current={item.id === page ? 'page' : undefined}
                      onClick={() => select({ kind: 'settings', id: item.id })}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm ${item.id === page ? 'bg-accent/15 text-fg' : 'text-fg/80 hover:bg-fg/5 hover:text-fg'}`}
                    >
                      <item.icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </nav>
      <section aria-label={current?.title} className="min-w-0 flex-1 overflow-y-auto px-6 pb-6">
        <h1 className={PAGE_TITLE}>{current?.title}</h1>
        <p className="mt-1 text-sm text-fg-muted">{current?.description}</p>
        <div className="mt-4">
          {page === 'claude-code' && <ClaudeCodePage />}
          {page === 'copilot' && <CopilotPage />}
          {page === 'chat' && <ChatPage />}
          {page === 'notifications' && <NotificationsPage />}
          {page === 'appearance' && <AppearancePage />}
          {page === 'plugins-find' && <FindPluginsPage />}
          {page === 'plugins-installed' && <InstalledPluginsPage />}
          {page === 'plugins-options' && <PluginOptionsPage />}
          {page === 'git' && <GitPage />}
          {page === 'github' && <GitHubPage />}
          {page === 'shortcuts' && <ShortcutsPage />}
          {page === 'updates' && <UpdatesPage />}
          {page === 'environment' && <EnvironmentEditor settingKey={ENVIRONMENT_SETTING} />}
          {page === 'mcp' && <McpSettingsPage />}
          {page === 'artifacts' && <ArtifactsSettingsPage />}
          {page === 'repositories' && <RepositoriesPage />}
          {page === 'advanced' && <AdvancedPage />}
        </div>
      </section>
    </div>
  )
}

export { PAGES } from './settings/pages.tsx'
