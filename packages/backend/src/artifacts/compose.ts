import { ASPECT_RATIO_META, DEFAULT_THEMES, UI_TOKENS } from '@batonstand/protocol'

/**
 * A published page: the agent's HTML with the app's colours, the base styles, its data and the
 * `artifact` library put at the start of its head, so it's one file that needs nothing else.
 */

const variables = (appearance: 'light' | 'dark') =>
  UI_TOKENS.map((token) => `--${token}: ${DEFAULT_THEMES[appearance].ui[token]};`).join(' ')

/** The built-in themes' colours as CSS variables, following the system's appearance. */
export const TOKENS_CSS = `:root { color-scheme: light dark; ${variables('light')} }
@media (prefers-color-scheme: dark) { :root { ${variables('dark')} } }`

/** The base styles of a page that brings no `theme.css`. */
export const THEME_CSS = `*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--fg);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
h1, h2, h3 { line-height: 1.25; margin: 0 0 12px; }
h1 { font-size: 20px; } h2 { font-size: 16px; } h3 { font-size: 14px; }
a { color: var(--accent); }
code, pre { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
pre { background: var(--bg-elevated); border: 1px solid var(--border); border-radius: 6px;
  padding: 12px; overflow: auto; }
table { border-collapse: collapse; }
th, td { border: 1px solid var(--border); padding: 4px 8px; text-align: left; }`

/** `artifact.data()`: what the folder's `data.json` held when published, or null. */
const LIBRARY = `(() => {
  const held = document.getElementById('artifact-data')
  const data = held ? JSON.parse(held.textContent) : null
  window.artifact = Object.freeze({ data: () => data })
})()`

/** Keeps a style sheet from closing its element early. */
const inStyle = (css: string) => `<style>\n${css.replaceAll(/<\/(style)/gi, '<\\/$1')}\n</style>`

export function compose(
  html: string,
  { data, themeCss, tokensCss }: { data?: unknown; themeCss?: string; tokensCss?: string },
): string {
  const parts = [
    '<meta charset="utf-8">',
    inStyle(tokensCss ?? TOKENS_CSS),
    inStyle(themeCss ?? THEME_CSS),
    ...(data === undefined
      ? []
      : [
          // Escaped so that nothing in the data can end the element.
          `<script type="application/json" id="artifact-data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`,
        ]),
    `<script>${LIBRARY}</script>`,
  ].join('\n')
  // The first of these the page has; what it declares afterwards wins over what's put in.
  for (const opening of [/<head(?:\s[^>]*)?>/i, /<html(?:\s[^>]*)?>/i, /<!doctype[^>]*>/i]) {
    const found = opening.exec(html)
    if (found) {
      const at = found.index + found[0].length
      return `${html.slice(0, at)}\n${parts}\n${html.slice(at)}`
    }
  }
  return `<!doctype html>\n${parts}\n${html}`
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
}

/** The page's `<title>`, if it has one with words in it. */
export function pageTitle(html: string): string | undefined {
  const title = /<title(?:\s[^>]*)?>([^<]*)<\/title>/i.exec(html)?.[1]
  const text = title
    ?.replaceAll(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name] ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
  return text ? text.slice(0, 200) : undefined
}

/** The shape the page asks to be shown in, as width over height, kept to sensible ones. */
export function aspectRatio(html: string): number | null {
  for (const [meta] of html.matchAll(/<meta\s[^>]*>/gi)) {
    if (!meta.includes(`"${ASPECT_RATIO_META}"`) && !meta.includes(`'${ASPECT_RATIO_META}'`)) {
      continue
    }
    const found = /content\s*=\s*["']\s*(\d+(?:\.\d+)?)\s*(?:[/:]\s*(\d+(?:\.\d+)?))?\s*["']/i.exec(
      meta,
    )
    const ratio = Number(found?.[1]) / Number(found?.[2] ?? 1)
    return Number.isFinite(ratio) && ratio > 0 ? Math.min(4, Math.max(0.25, ratio)) : null
  }
  return null
}
