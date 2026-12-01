import { useSyncExternalStore } from 'react'
import type { GrammarState, HighlighterCore, ThemedToken, ThemeRegistrationAny } from 'shiki/core'

/**
 * Syntax highlighting with Shiki's JavaScript regex engine: the content security policy allows
 * neither WebAssembly nor inline `style` attributes, so tokens come back as data and React sets
 * their colours through the CSSOM. Each language loads on first use.
 */
const LANGUAGES = {
  bash: () => import('shiki/langs/bash.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
} as const

export type Language = keyof typeof LANGUAGES

const ALIASES: Record<string, Language> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  h: 'c',
  cc: 'cpp',
  hpp: 'cpp',
  htm: 'html',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsonc: 'json',
  kt: 'kotlin',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  yml: 'yaml',
  patch: 'diff',
}

/** The language for a fence tag or file extension, if we highlight it. */
export function languageFor(name: string | undefined): Language | undefined {
  if (!name) return undefined
  const key = name.toLowerCase()
  if (key in LANGUAGES) return key as Language
  return ALIASES[key]
}

/** The language for a file path, from its extension. */
export function languageForPath(path: string): Language | undefined {
  const base = path.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? languageFor(base.slice(dot + 1)) : undefined
}

let highlighter: Promise<HighlighterCore> | undefined
const loaded = new Map<Language, Promise<void>>()

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(
    ([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
      createHighlighterCore({
        themes: [],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      }),
  )
  return highlighter
}

/** A token and its colour in the code theme. */
export interface Token {
  content: string
  color?: string
}

/** A code highlighting theme: TextMate's form, as Shiki and VS Code have it. */
export type CodeTheme = Exclude<ThemeRegistrationAny, string>

/** GitHub's code themes, for where no theme package says otherwise. */
export const GITHUB_CODE_THEMES = {
  light: () => import('shiki/themes/github-light.mjs').then((theme) => theme.default),
  dark: () => import('shiki/themes/github-dark.mjs').then((theme) => theme.default),
}

/** The theme in use: GitHub's light one until the app says otherwise. */
let source: () => Promise<CodeTheme> = GITHUB_CODE_THEMES.light
let name = 'default'
let version = 0
const watchers = new Set<() => void>()
/** The highlighter's name for the theme in use, once it has loaded it. */
let themed: Promise<string> | undefined

/**
 * Highlights with another theme from now on: `id` tells themes apart. Code already shown is
 * highlighted again by whoever watches (`useCodeTheme`).
 */
export function setCodeTheme(id: string, theme: CodeTheme | (() => Promise<CodeTheme>)): void {
  if (id === name) return
  name = id
  source = typeof theme === 'function' ? theme : () => Promise.resolve(theme)
  themed = undefined
  version += 1
  for (const watcher of [...watchers]) watcher()
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

/** Goes up each time the code theme changes: highlight again when it does. */
export function useCodeTheme(): number {
  const current = () => version
  return useSyncExternalStore(watch, current, current)
}

/** The highlighter, with a language and the theme in use loaded. */
async function highlighterFor(
  language: Language,
): Promise<{ core: HighlighterCore; theme: string }> {
  const core = await getHighlighter()
  let ready = loaded.get(language)
  if (!ready) {
    ready = LANGUAGES[language]().then((mod) => core.loadLanguage(mod.default))
    loaded.set(language, ready)
  }
  const [id, load] = [name, source]
  themed ??= load().then(async (theme) => {
    // Under our own name: two themes may call themselves the same.
    await core.loadTheme({ ...theme, name: id })
    return id
  })
  const [theme] = await Promise.all([themed, ready])
  return { core, theme }
}

/** Code highlighted line by line. */
export async function highlight(code: string, language: Language): Promise<Token[][]> {
  const { core, theme } = await highlighterFor(language)
  const { tokens } = core.codeToTokens(code, { lang: language, theme })
  return tokens.map((line) => line.map(toToken))
}

/** Lines highlighted at once: small enough that scrolling doesn't stutter meanwhile. */
const CHUNK_LINES = 100

/**
 * Highlights many lines a batch at a time, letting the page breathe between batches. Each batch
 * continues from where the last one ended (inside a comment, say). Stops once `cancelled`.
 */
export async function highlightInBatches(
  lines: readonly string[],
  language: Language,
  onBatch: (start: number, tokens: Token[][]) => void,
  cancelled: () => boolean = () => false,
): Promise<void> {
  const { core, theme } = await highlighterFor(language)
  let grammarState: GrammarState | undefined
  for (let start = 0; start < lines.length; start += CHUNK_LINES) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (cancelled()) return
    // A stray carriage return would count as a line break, and put the rest out of step.
    const code = lines
      .slice(start, start + CHUNK_LINES)
      .map((line) => line.replaceAll('\r', ''))
      .join('\n')
    const result = core.codeToTokens(code, { lang: language, theme, grammarState })
    grammarState = result.grammarState
    onBatch(
      start,
      result.tokens.map((line) => line.map(toToken)),
    )
  }
}

const toToken = ({ content, color }: ThemedToken): Token => ({ content, color })
