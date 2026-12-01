import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import {
  contrastWarnings,
  DEFAULT_THEME_PACKAGE,
  resolveTheme,
  SyntaxTheme,
  type Theme,
  ThemePackage,
} from '@batonstand/protocol'

/**
 * The installed theme packages, read from their folders. Only JSON is read, and
 * only from inside a package's own folder: nothing in a theme is run.
 */

/** The largest file of a package that's read. */
const MAX_BYTES = 2 * 1024 * 1024

/** A JSON file inside `folder`, wherever its links lead staying inside it. */
async function readJson(folder: string, path: string): Promise<unknown> {
  const root = await realpath(folder)
  const file = await realpath(join(root, path))
  if (!file.startsWith(root + sep)) throw new Error(`${path} is outside the package`)
  if ((await stat(file)).size > MAX_BYTES) throw new Error(`${path} is too large`)
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${path} isn’t valid JSON`)
    throw error
  }
}

interface Installed {
  theme: Theme
  folder: string
  /** The code highlighting file, within the folder. */
  syntax: string | undefined
}

interface Loaded {
  themes: Installed[]
  problems: string[]
}

const reason = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT'
    ? 'a file it names is missing'
    : error instanceof Error
      ? error.message
      : String(error)

/** One package's themes. A theme that can't be read is left out and said so. */
async function loadPackage(folder: string, builtIn: boolean): Promise<Loaded> {
  const manifest = ThemePackage.safeParse(await readJson(folder, 'package.json'))
  if (!manifest.success) throw new Error('its package.json doesn’t describe themes')
  const { name, version, batonstand } = manifest.data
  const loaded: Loaded = { themes: [], problems: [] }
  for (const entry of batonstand.themes) {
    const id = `${name}/${entry.id}`
    try {
      const resolved = resolveTheme(entry.appearance, await readJson(folder, entry.tokens))
      loaded.problems.push(...resolved.problems.map((problem) => `${id}: ${problem}`))
      loaded.themes.push({
        folder,
        syntax: resolved.syntax,
        theme: {
          id,
          label: entry.label,
          appearance: entry.appearance,
          packageName: name,
          version,
          builtIn,
          colors: resolved.colors,
          warnings: contrastWarnings(resolved.colors),
        },
      })
    } catch (error) {
      loaded.problems.push(`${id}: ${reason(error)}`)
    }
  }
  return loaded
}

/**
 * What a package about to be installed brings: its themes' names, and what of it can't be used.
 * Throws if it isn't a theme package at all.
 */
export async function inspectThemes(folder: string) {
  const { themes, problems } = await loadPackage(folder, false)
  for (const { theme, syntax } of themes) {
    if (!syntax) continue
    try {
      SyntaxTheme.parse(await readJson(folder, syntax))
    } catch {
      problems.push(`${theme.id}: its code colours can’t be read`)
    }
  }
  return { themes: themes.map((installed) => installed.theme), problems }
}

/** The app’s own package first, then by name. */
const order = (a: Installed, b: Installed) =>
  Number(b.theme.packageName === DEFAULT_THEME_PACKAGE) -
    Number(a.theme.packageName === DEFAULT_THEME_PACKAGE) ||
  a.theme.packageName.localeCompare(b.theme.packageName)

/** The themes of several packages' folders; one that can't be read is said so. */
async function loadFolders(folders: readonly string[], builtIn: boolean): Promise<Loaded> {
  const all: Loaded = { themes: [], problems: [] }
  for (const folder of folders) {
    try {
      const loaded = await loadPackage(folder, builtIn)
      all.themes.push(...loaded.themes)
      all.problems.push(...loaded.problems)
    } catch (error) {
      all.problems.push(`${basename(folder)}: ${reason(error)}`)
    }
  }
  return all
}

async function loadBuiltIn(dir: string | undefined): Promise<Loaded> {
  if (!dir) return { themes: [], problems: [] }
  const entries = await readdir(dir, { withFileTypes: true })
  const folders = entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name))
  return loadFolders(folders, true)
}

export function createThemeService(
  builtInDir: string | undefined,
  /** The folders of the installed theme packages that are turned on. */
  installed: () => Promise<string[]> = async () => [],
) {
  /** The built-in packages can't change while the app runs. */
  let builtIn: Promise<Loaded> | undefined
  const loadOwn = () => {
    builtIn ??= loadBuiltIn(builtInDir).then((all) => {
      for (const problem of all.problems) console.warn(`[themes] ${problem}`)
      return all
    })
    return builtIn
  }
  /** Installed packages are read each time: they're few, and come and go. */
  const load = async (): Promise<Loaded> => {
    const [own, others] = await Promise.all([
      loadOwn(),
      installed().then((folders) => loadFolders(folders, false)),
    ])
    // An installed package can't stand in for a theme of the app's own.
    const taken = new Set(own.themes.map((t) => t.theme.packageName))
    return {
      // Within a package, themes stay in the order it lists them.
      themes: [...own.themes, ...others.themes.filter((t) => !taken.has(t.theme.packageName))].sort(
        order,
      ),
      problems: [...own.problems, ...others.problems],
    }
  }

  return {
    async list() {
      const { themes, problems } = await load()
      return { themes: themes.map((installed) => installed.theme), problems }
    },
    /** The names of the app's own theme packages, which nothing installed may take. */
    async builtInPackages() {
      return new Set((await loadOwn()).themes.map((t) => t.theme.packageName))
    },
    async syntax(id: string) {
      const found = (await load()).themes.find((installed) => installed.theme.id === id)
      if (!found?.syntax) return { syntax: null }
      try {
        return { syntax: SyntaxTheme.parse(await readJson(found.folder, found.syntax)) }
      } catch (error) {
        console.warn(`[themes] ${id}: couldn’t read its code colours:`, reason(error))
        return { syntax: null }
      }
    },
  }
}

export type ThemeService = ReturnType<typeof createThemeService>
