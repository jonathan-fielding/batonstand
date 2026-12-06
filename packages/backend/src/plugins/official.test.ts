import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import semver from 'semver'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createThemeService } from '../themes/service.ts'
import { createFakeRegistry } from './fake-registry.ts'
import { createPluginService } from './service.ts'

/**
 * The official packages in `themes/` and `plugins/`, before they're published: each is packed
 * as npm would, then installed through the app's own checks from a stand-in registry.
 */
const ROOT = join(import.meta.dirname, '../../../..')
const BUILT_IN = join(ROOT, 'apps/desktop/themes')

/** The package folders in a directory. */
const packagesIn = (directory: string) =>
  readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(directory, entry.name))
    .filter((folder) => existsSync(join(folder, 'package.json')))

/** As `themes/dracula`. */
const folders = ['themes', 'plugins'].flatMap((root) =>
  packagesIn(join(ROOT, root)).map((folder) => `${root}/${basename(folder)}`),
)

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const manifestOf = (folder: string) => readJson(join(ROOT, folder, 'package.json'))

let npm: Awaited<ReturnType<typeof createFakeRegistry>>
const scratch = mkdtempSync(join(tmpdir(), 'baton-official-'))
/** What `npm pack` put in each package. */
const packed = new Map<string, string[]>()

beforeAll(async () => {
  npm = await createFakeRegistry()
  for (const folder of folders) {
    // As the publish script does for one with code to build.
    if (manifestOf(folder).scripts?.build) {
      execFileSync('pnpm', ['run', 'build'], { cwd: join(ROOT, folder), stdio: 'pipe' })
    }
    const output = execFileSync(
      'npm',
      ['pack', '--json', '--ignore-scripts', '--pack-destination', scratch],
      { cwd: join(ROOT, folder), encoding: 'utf8' },
    )
    // npm 11 answers with a list, npm 12 with an object by package name: the one value of either.
    const [result] = Object.values(JSON.parse(output)) as {
      filename: string
      files: { path: string }[]
    }[]
    if (!result) throw new Error(`npm pack made nothing of ${folder}`)
    packed.set(
      folder,
      result.files.map((file) => file.path),
    )
    npm.publishTarball(manifestOf(folder), readFileSync(join(scratch, result.filename)))
  }
}, 120_000)

afterAll(async () => {
  await npm?.close()
  rmSync(scratch, { recursive: true, force: true })
})

describe('the official packages', () => {
  it('have names of their own', () => {
    const builtIn = packagesIn(BUILT_IN).map((f) => readJson(join(f, 'package.json')).name)
    const names = folders.map((folder) => manifestOf(folder).name)
    expect(new Set([...builtIn, ...names]).size).toBe(builtIn.length + names.length)
    expect(folders.length).toBeGreaterThan(0)
  })

  describe.each(folders)('%s', (folder) => {
    const manifest = manifestOf(folder)

    it('is described as npm and its provenance need', () => {
      // A theme's name says it is one: themes/nord would be @batonstand/theme-nord.
      const [root, name] = folder.split('/')
      expect(manifest.name).toBe(`@batonstand/${root === 'themes' ? 'theme-' : ''}${name}`)
      expect(semver.valid(manifest.version)).toBe(manifest.version)
      expect(manifest.private).toBeUndefined()
      expect(manifest.license).toBe('MIT')
      expect(manifest.keywords).toContain('batonstand-plugin')
      // Every package names this repository; the publish script checks it's the one building.
      expect(manifest.repository).toEqual({
        type: 'git',
        url: manifestOf(folders[0] as string).repository.url,
        directory: folder,
      })
      expect(manifest.publishConfig).toEqual({ access: 'public', provenance: true })
      // Nothing npm would run by itself, for whoever installs it with npm.
      const lifecycle = /^(pre|post)?(install|pack|publish|version)$|^prepare|^prepublish/
      expect(Object.keys(manifest.scripts ?? {}).filter((one) => lifecycle.test(one))).toEqual([])
      expect(manifest.dependencies).toBeUndefined()
    })

    it('packs its licence, readme, picture and what it names, and nothing else', () => {
      const themes: { tokens: string }[] = manifest.batonstand.themes ?? []
      const named = themes.flatMap(({ tokens }) => {
        const file = readJson(join(ROOT, folder, tokens))
        return [tokens, ...(file.syntax ? [file.syntax] : [])]
      })
      if (manifest.batonstand.main) named.push(manifest.batonstand.main)
      const { ui } = manifest.batonstand
      if (ui) {
        const pages = join(ui, '.')
        named.push(...readdirSync(join(ROOT, folder, pages)).map((file) => join(pages, file)))
      }
      const expected = [
        'LICENSE',
        'README.md',
        'package.json',
        // What the app can show of it before it's installed.
        'docs/images/default.png',
        ...named,
      ].map((path) => path.replace(/^\.\//, ''))
      expect(packed.get(folder)?.sort()).toEqual(expected.sort())
    })

    it('installs as the app would, with nothing to warn of', async () => {
      const own = createThemeService(BUILT_IN)
      const plugins = createPluginService({
        dir: join(scratch, 'installed', folder),
        registry: () => npm.url,
        requireProvenance: () => false,
        reserved: own.builtInPackages,
      })
      const preview = await plugins.prepare(manifest.name)
      expect(preview.warnings).toEqual([])
      expect(preview.themes).toEqual(
        (manifest.batonstand.themes ?? []).map((theme: { label: string }) => theme.label),
      )
      await plugins.confirm(preview.token)
      if (manifest.batonstand.kind === 'extension') {
        const [installed] = await plugins.extensions()
        expect(installed).toMatchObject({ name: manifest.name })
        // Its code loads on its own, with nothing of this repository's.
        const module = await import(join(installed?.folder ?? '', manifest.batonstand.main))
        expect(module.activate).toBeTypeOf('function')
        return
      }

      const themes = createThemeService(BUILT_IN, plugins.themeFolders)
      const { themes: all, problems } = await themes.list()
      expect(problems).toEqual([])
      const added = all.filter((theme) => !theme.builtIn)
      expect(added).toHaveLength(manifest.batonstand.themes.length)
      for (const theme of added) {
        // Readable, and with its code colours.
        expect(theme.warnings, theme.label).toEqual([])
        expect((await themes.syntax(theme.id)).syntax, theme.label).not.toBeNull()
      }
    })
  })
})
