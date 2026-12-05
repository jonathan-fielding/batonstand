import { type Appearance, applyTheme } from '@batonstand/ui'
import {
  GITHUB_CODE_THEMES,
  setCodeTheme,
  Transcript,
  useExpanded,
} from '@batonstand/ui/transcript'
import { TRANSCRIPT_FIXTURES } from '@batonstand/ui/transcript/fixtures'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

/**
 * A Storybook-style page of fixture transcripts, for looking at the cards and for
 * the e2e snapshot. Only debug builds and the dev server include it: open /gallery.html.
 * `?appearance=dark` and `?expand=1` set the starting state.
 */
const params = new URLSearchParams(location.search)
const utcTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

function Gallery() {
  const [appearance, setAppearance] = useState<Appearance>(
    params.get('appearance') === 'dark' ? 'dark' : 'light',
  )
  const { expandAll, setExpandAll } = useExpanded()
  useEffect(() => {
    applyTheme(document.documentElement, appearance)
    setCodeTheme(appearance, GITHUB_CODE_THEMES[appearance])
  }, [appearance])
  useEffect(() => {
    if (params.get('expand') === '1') useExpanded.getState().setExpandAll(true)
  }, [])

  return (
    <div className="h-full overflow-y-auto select-text">
      <header className="sticky top-0 z-10 flex items-center gap-4 border-b border-border bg-bg px-6 py-3">
        <h1 className="text-sm font-semibold">Transcript gallery</h1>
        <label className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            checked={appearance === 'dark'}
            onChange={(event) => setAppearance(event.target.checked ? 'dark' : 'light')}
          />
          Dark
        </label>
        <label className="flex items-center gap-1 text-sm">
          <input type="checkbox" checked={expandAll} onChange={() => setExpandAll(!expandAll)} />
          Expand all
        </label>
      </header>
      <main className="mx-auto max-w-3xl space-y-10 px-6 py-6">
        {TRANSCRIPT_FIXTURES.map((fixture) => (
          <section key={fixture.id} data-fixture={fixture.id} aria-labelledby={`f-${fixture.id}`}>
            <h2 id={`f-${fixture.id}`} className="mb-3 text-xs font-medium text-fg-muted uppercase">
              {fixture.title}
            </h2>
            <Transcript events={fixture.events} formatTime={(ms) => utcTime.format(ms)} />
          </section>
        ))}
      </main>
    </div>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')
createRoot(root).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
)
