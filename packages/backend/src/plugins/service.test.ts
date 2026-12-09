import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Notice } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createNotices } from '../notices.ts'
import { createThemeService } from '../themes/service.ts'
import { createFakeRegistry, extensionPackage, themePackage } from './fake-registry.ts'
import attestations from './fixtures/semver-7.8.6.attestations.json' with { type: 'json' }
import { createPluginService } from './service.ts'

const BUILT_IN = join(import.meta.dirname, '../../../../apps/desktop/themes')
const DAY = 24 * 60 * 60 * 1000

let npm: Awaited<ReturnType<typeof createFakeRegistry>>
let dir: string
let notices: Notice[]
let time: number
let requireProvenance: boolean

const service = (more: { onChange?: () => Promise<void> } = {}) => {
  const posted = createNotices()
  posted.watch((notice) => notices.push(notice))
  return createPluginService({
    dir,
    registry: () => npm.url,
    requireProvenance: () => requireProvenance,
    reserved: createThemeService(BUILT_IN).builtInPackages,
    notices: posted,
    now: () => time,
    ...more,
  })
}

beforeEach(async () => {
  npm = await createFakeRegistry()
  dir = join(mkdtempSync(join(tmpdir(), 'baton-plugins-')), 'plugins')
  notices = []
  time = 1_000_000
  requireProvenance = false
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  await npm.close()
  rmSync(join(dir, '..'), { recursive: true, force: true })
  vi.restoreAllMocks()
})

const lock = () => JSON.parse(readFileSync(join(dir, 'plugins.lock.json'), 'utf8'))
const staged = () => (existsSync(join(dir, '.staging')) ? readdirSync(join(dir, '.staging')) : [])

async function install(plugins: ReturnType<typeof service>, name: string, version?: string) {
  const preview = await plugins.prepare(name, version)
  await plugins.confirm(preview.token)
  return preview
}

describe('installing', () => {
  it('shows a package first, and installs it only when confirmed', async () => {
    npm.publish(themePackage('midnight', '1.0.0', { label: 'Midnight' }))
    const plugins = service()
    const preview = await plugins.prepare('midnight')
    expect(preview).toMatchObject({
      name: 'midnight',
      version: '1.0.0',
      publisher: 'someone',
      repository: 'https://github.com/acme/themes',
      provenance: null,
      themes: ['Midnight'],
      replaces: null,
      warnings: [],
    })
    expect((await plugins.list()).plugins).toEqual([])
    expect(await plugins.themeFolders()).toEqual([])

    await plugins.confirm(preview.token)
    expect(staged()).toEqual([])
    expect(await plugins.themeFolders()).toEqual([join(dir, 'midnight/1.0.0')])
    expect(lock().plugins[0]).toMatchObject({
      name: 'midnight',
      version: '1.0.0',
      integrity: expect.stringMatching(/^sha512-/),
      provenance: null,
      permissionsGranted: [],
      enabled: true,
    })
    const themes = createThemeService(BUILT_IN, plugins.themeFolders)
    const found = (await themes.list()).themes.find((t) => t.id === 'midnight/one')
    expect(found).toMatchObject({ builtIn: false, version: '1.0.0' })
    expect(found?.colors.ui.bg).toBe('#102030')
  })

  /** A package unpacked in a folder, as one being developed is. */
  function folderOf(files: Record<string, unknown>): string {
    const folder = mkdtempSync(join(tmpdir(), 'baton-folder-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    for (const [path, value] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true })
      writeFileSync(join(folder, path), typeof value === 'string' ? value : JSON.stringify(value))
    }
    return folder
  }

  it('loads a package from a folder, and again when asked, never asking npm', async () => {
    const { manifest, files } = themePackage('midnight', '1.0.0', {
      label: 'Midnight',
    })
    const folder = folderOf({
      ...files,
      'package.json': manifest,
      'node_modules/other/index.js': 'x',
      '.env': 'SECRET=1',
    })
    const plugins = service()
    const preview = await plugins.prepareFolder(folder)
    expect(preview).toMatchObject({
      name: 'midnight',
      publisher: 'this Mac',
      provenance: null,
      folder,
      themes: ['Midnight'],
      replaces: null,
      warnings: [],
    })
    await plugins.confirm(preview.token)
    const installed = join(dir, 'midnight/1.0.0')
    expect(readdirSync(installed).sort()).toEqual(['one.json', 'package.json'])
    expect((await plugins.list()).plugins[0]).toMatchObject({
      folder,
      enabled: true,
    })

    // Changed in the folder: the same version is copied again.
    writeFileSync(join(folder, 'one.json'), JSON.stringify({ ui: { bg: '#203040' } }))
    const again = await plugins.prepareFolder(folder)
    expect(again).toMatchObject({ replaces: '1.0.0', warnings: [] })
    await plugins.confirm(again.token)
    expect(readFileSync(join(installed, 'one.json'), 'utf8')).toContain('#203040')

    expect(await plugins.checkUpdates()).toEqual({ updated: [] })
    expect(npm.requests).toEqual([])
    expect((await plugins.list()).plugins[0]).toMatchObject({
      folder,
      unpublished: false,
    })
  })

  it('says when a folder would replace what came from npm', async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    const plugins = service()
    await install(plugins, 'midnight')
    const { manifest, files } = themePackage('midnight', '1.0.0')
    const folder = folderOf({ ...files, 'package.json': manifest })
    const { warnings } = await plugins.prepareFolder(folder)
    expect(warnings).toEqual([
      `The installed version is from npm; this one is from the folder ${folder}.`,
    ])
  })

  it('refuses a folder that a download would be refused for', async () => {
    const { manifest, files } = themePackage('midnight', '1.0.0')
    const plugins = service()
    const refusal = async (folder: string) =>
      plugins.prepareFolder(folder).then(
        () => 'accepted',
        (error: Error) => error.message,
      )
    const needing = { ...manifest, dependencies: { leftpad: '1' } }
    expect(await refusal(folderOf({ ...files, 'package.json': needing }))).toContain(
      'self-contained',
    )
    expect(await refusal(folderOf({ 'package.json': 'not JSON' }))).toContain('no readable')
    expect(await refusal(folderOf({ 'package.json': 'null' }))).toContain('needs a name')
    expect(await refusal(folderOf({}))).toContain('no readable')
    expect(await refusal('/nowhere/at/all')).toContain('no folder')
    expect(await refusal('relative')).toContain('whole path')
    const linked = folderOf({ ...files, 'package.json': manifest })
    symlinkSync('/etc/hosts', join(linked, 'link.json'))
    expect(await refusal(linked)).toContain('isn’t a plain file')
    expect(staged()).toEqual([])
  })

  it('drops what’s cancelled', async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    const plugins = service()
    const { token } = await plugins.prepare('midnight')
    expect(staged()).toHaveLength(1)
    await plugins.cancel(token)
    expect(staged()).toEqual([])
    await expect(plugins.confirm(token)).rejects.toThrow(/Start the install again/)
  })

  it('installs a scoped package, and a version asked for by range', async () => {
    npm.publish(themePackage('@acme/night', '1.0.0'))
    npm.publish(themePackage('@acme/night', '1.2.0'))
    npm.publish(themePackage('@acme/night', '2.0.0'))
    const plugins = service()
    await install(plugins, '@acme/night', '^1.0.0')
    expect(await plugins.themeFolders()).toEqual([join(dir, '@acme/night/1.2.0')])
    await expect(plugins.prepare('@acme/night', '3.0.0')).rejects.toThrow(/npm has no/)
    await expect(plugins.prepare('nobody')).rejects.toThrow(/npm has no package nobody/)
  })

  it('refuses a download rewritten along with its checksum', async () => {
    npm.publish({ ...themePackage('midnight', '1.0.0'), rewritten: true })
    await expect(service().prepare('midnight')).rejects.toMatchObject({
      code: 'plugin_refused',
      message: expect.stringMatching(/registry signature/),
    })
    expect(staged()).toEqual([])
  })

  it('refuses a package the registry didn’t sign', async () => {
    npm.publish({ ...themePackage('midnight', '1.0.0'), unsigned: true })
    await expect(service().prepare('midnight')).rejects.toMatchObject({
      code: 'plugin_refused',
      message: expect.stringMatching(/hasn’t signed/),
    })
  })

  it('trusts a custom registry that publishes no keys', async () => {
    const quiet = await createFakeRegistry({ keys: false })
    try {
      quiet.publish({ ...themePackage('midnight', '1.0.0'), unsigned: true })
      const plugins = createPluginService({
        dir,
        registry: () => quiet.url,
        requireProvenance: () => false,
        reserved: createThemeService(BUILT_IN).builtInPackages,
        notices: createNotices(),
        now: () => time,
      })
      await expect(plugins.prepare('midnight')).resolves.toBeDefined()
    } finally {
      await quiet.close()
    }
  })

  it('refuses a tampered download', async () => {
    npm.publish({ ...themePackage('midnight', '1.0.0'), tamper: true })
    await expect(service().prepare('midnight')).rejects.toMatchObject({
      code: 'plugin_refused',
      message: expect.stringMatching(/tampered with/),
    })
    expect(staged()).toEqual([])
  })

  it('refuses provenance that’s about something else', async () => {
    npm.publish({ ...themePackage('midnight', '1.0.0'), attestations })
    await expect(service().prepare('midnight')).rejects.toThrow(/about a different package/)
  })

  it('refuses a package without provenance when it’s required', async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    requireProvenance = true
    await expect(service().prepare('midnight')).rejects.toThrow(/only packages with it/)
    expect(npm.requests.some((path) => path.startsWith('tarballs/'))).toBe(true)
  })

  it('refuses what it can’t or mustn’t install', async () => {
    const plugins = service()
    const refuses = async (manifest: Record<string, unknown>, why: RegExp) => {
      npm.publish(themePackage('odd', '1.0.0', { manifest }))
      await expect(plugins.prepare('odd')).rejects.toThrow(why)
    }
    await refuses({ batonstand: { kind: 'extension' } }, /description can’t be used: main/)
    await refuses({ batonstand: undefined }, /isn’t a Batonstand plugin/)
    await refuses({ engines: { batonstand: '^2.0.0' } }, /needs plugin version/)
    await refuses({ engines: undefined }, /which Batonstand/)
    await refuses({ dependencies: { leftpad: '1.0.0' } }, /depends on leftpad/)
    await refuses({ peerDependencies: { react: '*' } }, /depends on react/)
    npm.publish(themePackage('@batonstand/theme-nord', '9.0.0'))
    await expect(plugins.prepare('@batonstand/theme-nord')).rejects.toThrow(/app’s own/)
    await expect(plugins.prepare('plugins.lock.json')).rejects.toThrow(/app’s own/)
    const empty = themePackage('empty', '1.0.0')
    npm.publish({ ...empty, files: {} })
    await expect(plugins.prepare('empty')).rejects.toThrow(/None of its themes/)
    expect(staged()).toEqual([])
  })

  it('never runs a package’s scripts', async () => {
    const marker = join(dir, '..', 'ran')
    npm.publish(
      themePackage('scripted', '1.0.0', {
        manifest: {
          scripts: {
            preinstall: `touch ${marker}`,
            postinstall: `touch ${marker}`,
          },
        },
      }),
    )
    await install(service(), 'scripted')
    expect(existsSync(marker)).toBe(false)
  })

  it('turns themes off and on, and removes them', async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    const plugins = service()
    await install(plugins, 'midnight')
    await plugins.setEnabled('midnight', false)
    expect(await plugins.themeFolders()).toEqual([])
    await plugins.remove('midnight')
    expect((await plugins.list()).plugins).toEqual([])
    expect(existsSync(join(dir, 'midnight'))).toBe(false)
    await expect(plugins.remove('midnight')).rejects.toThrow(/isn’t installed/)
  })

  it('sets aside a lockfile it can’t trust', async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    const plugins = service()
    await install(plugins, 'midnight')
    const edited = lock()
    edited.plugins[0].name = '../../elsewhere'
    writeFileSync(join(dir, 'plugins.lock.json'), JSON.stringify(edited))
    expect((await plugins.list()).plugins).toEqual([])
    expect(existsSync(join(dir, 'plugins.lock.json.bad'))).toBe(true)
  })
})

describe('extensions', () => {
  const hello = (version: string, more: Parameters<typeof extensionPackage>[2] | object = {}) =>
    extensionPackage('hello', version, {
      main: 'export function activate() {}',
      pages: { 'index.html': '<h1>Hello</h1>' },
      permissions: { network: ['https://api.example.com'] },
      contributes: {
        pages: [{ id: 'hi', title: 'Hi' }],
        commands: [{ id: 'greet', title: 'Greet' }],
      },
      ...more,
    })

  it('says what one asks for, and grants it when installed', async () => {
    npm.publish(hello('1.0.0'))
    const changed = vi.fn(async () => {})
    const plugins = service({ onChange: changed })
    const preview = await plugins.prepare('hello')
    expect(preview).toMatchObject({
      kind: 'extension',
      themes: [],
      permissions: ['network:https://api.example.com'],
      adds: ['Page: Hi', 'Command: Greet'],
      warnings: [],
    })
    expect(await plugins.extensions()).toEqual([])
    expect(changed).not.toHaveBeenCalled()
    await plugins.confirm(preview.token)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await plugins.extensions()).toEqual([
      {
        name: 'hello',
        installedAt: 1_000_000,
        version: '1.0.0',
        permissionsGranted: ['network:https://api.example.com'],
        folder: join(dir, 'hello/1.0.0'),
      },
    ])
    expect(await plugins.themeFolders()).toEqual([])
    await plugins.setEnabled('hello', false)
    expect(await plugins.extensions()).toEqual([])
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it.each([
    [
      'permissions this version can’t give',
      { permissions: { camera: true, shell: true } },
      /asks for camera, shell, which/,
    ],
    ['a pattern that isn’t one', { permissions: { network: ['*'] } }, /description can’t be used/],
    ['pages it didn’t pack', { pages: { 'other.html': '' } }, /has no index\.html/],
  ])('refuses %s', async (_what, more, why) => {
    npm.publish(hello('1.0.0', more))
    await expect(service().prepare('hello')).rejects.toThrow(why)
    expect(staged()).toEqual([])
  })

  it('takes one with only a board and no pages of its own, and says what it adds', async () => {
    npm.publish(
      extensionPackage('hello', '1.0.0', {
        main: 'export function activate() {}',
        permissions: { workspaceContext: true },
        contributes: {
          pages: [{ id: 'issues', title: 'Issues' }],
          boards: [{ id: 'issues', provider: 'issues' }],
          mentions: [{ trigger: '#', provider: 'issues' }],
        },
      }),
    )
    const prepared = await service().prepare('hello')
    expect(prepared).toMatchObject({
      adds: ['Board: Issues', 'Things to mention after #'],
    })
  })

  it('refuses one whose main file isn’t there', async () => {
    const published = hello('1.0.0')
    npm.publish({ ...published, files: { 'ui/index.html': '' } })
    await expect(service().prepare('hello')).rejects.toThrow(/main file, \.\/host\.mjs, isn’t/)
  })

  it('asks before a theme turns into code', async () => {
    npm.publish(themePackage('hello', '1.0.0'))
    const plugins = service()
    await install(plugins, 'hello')
    npm.publish(hello('2.0.0', { permissions: {} }))
    expect(await plugins.checkUpdates()).toEqual({ updated: [] })
    expect((await plugins.list()).plugins[0]?.update?.reasons).toEqual([
      'It was a theme, and is now an extension.',
    ])
    expect(await plugins.extensions()).toEqual([])
  })

  it('updates by itself only while it asks for no more', async () => {
    npm.publish(hello('1.0.0'))
    const plugins = service()
    await install(plugins, 'hello')
    npm.publish(hello('1.1.0', { permissions: {} }))
    expect(await plugins.checkUpdates()).toEqual({ updated: ['hello'] })
    expect((await plugins.extensions())[0]?.permissionsGranted).toEqual([])

    npm.publish(hello('2.0.0', { permissions: { secrets: true } }))
    expect(await plugins.checkUpdates()).toEqual({ updated: [] })
    expect((await plugins.list()).plugins[0]?.update).toEqual({
      version: '2.0.0',
      reasons: ['It asks for more: Keep secrets of its own, encrypted with your Keychain.'],
    })
    expect((await plugins.extensions())[0]).toMatchObject({
      version: '1.1.0',
      permissionsGranted: [],
    })
  })
})

describe('searching', () => {
  it('lists packages with what’s known about each', async () => {
    npm.publish(themePackage('midnight', '1.0.0', { label: 'Midnight' }))
    npm.publish({
      ...themePackage('noon', '2.0.0'),
      publisher: 'ada',
      attestations,
    })
    const { results } = await service().search('')
    expect(results).toEqual([
      {
        name: 'midnight',
        version: '1.0.0',
        description: 'Midnight, a theme',
        publisher: 'someone',
        weeklyDownloads: 1234,
        repository: 'https://github.com/acme/themes',
        hasProvenance: false,
        kind: 'theme',
      },
      expect.objectContaining({
        name: 'noon',
        publisher: 'ada',
        hasProvenance: true,
      }),
    ])
    expect((await service().search('noon')).results.map((r) => r.name)).toEqual(['noon'])
  })

  it('says when the registry can’t be reached', async () => {
    const plugins = service()
    await npm.close()
    await expect(plugins.search('')).rejects.toMatchObject({
      code: 'registry_unavailable',
    })
  })
})

describe('updating', () => {
  const installed = async () => {
    npm.publish(themePackage('midnight', '1.0.0'))
    const plugins = service()
    await install(plugins, 'midnight')
    notices.length = 0
    return plugins
  }

  it('installs a newer version where nothing needs asking', async () => {
    const plugins = await installed()
    await plugins.setEnabled('midnight', false)
    npm.publish(themePackage('midnight', '1.1.0'))
    expect(await plugins.checkUpdates()).toEqual({ updated: ['midnight'] })
    const [plugin] = (await plugins.list()).plugins
    // Still off, as it was.
    expect(plugin).toMatchObject({
      version: '1.1.0',
      enabled: false,
      update: null,
    })
    expect(existsSync(join(dir, 'midnight/1.0.0'))).toBe(false)
    expect(notices).toMatchObject([{ text: 'Updated midnight to 1.1.0.', plugins: true }])
  })

  it('asks first when the publisher changes', async () => {
    const plugins = await installed()
    npm.publish({ ...themePackage('midnight', '1.1.0'), publisher: 'mallory' })
    expect(await plugins.checkUpdates()).toEqual({ updated: [] })
    const [plugin] = (await plugins.list()).plugins
    expect(plugin?.version).toBe('1.0.0')
    expect(plugin?.update).toEqual({
      version: '1.1.0',
      reasons: ['Published by mallory; the installed version was published by someone.'],
    })
    expect(staged()).toEqual([])
    // Approving it shows the same, and installs.
    const preview = await install(plugins, 'midnight', '1.1.0')
    expect(preview.replaces).toBe('1.0.0')
    expect(preview.warnings).toEqual(plugin?.update?.reasons)
    expect((await plugins.list()).plugins[0]).toMatchObject({
      version: '1.1.0',
      update: null,
    })
  })

  it('leaves a tampered update uninstalled, and says so', async () => {
    const plugins = await installed()
    npm.publish({ ...themePackage('midnight', '1.1.0'), tamper: true })
    expect(await plugins.checkUpdates()).toEqual({ updated: [] })
    expect((await plugins.list()).plugins[0]?.version).toBe('1.0.0')
    expect(notices[0]?.text).toMatch(/Couldn’t update midnight to 1.1.0.*tampered/)
  })

  it('reports a deprecated version, and turns off an unpublished one', async () => {
    const plugins = await installed()
    npm.publish({
      ...themePackage('midnight', '1.0.0'),
      deprecated: 'Use noon.',
    })
    await plugins.checkUpdates()
    expect((await plugins.list()).plugins[0]).toMatchObject({
      deprecated: 'Use noon.',
      enabled: true,
    })
    npm.unpublish('midnight')
    await plugins.checkUpdates()
    await plugins.checkUpdates()
    expect((await plugins.list()).plugins[0]).toMatchObject({
      unpublished: true,
      enabled: false,
    })
    expect(notices.filter((n) => n.tone === 'warning')).toHaveLength(1)
  })

  it('looks once a day, and only when something is installed', async () => {
    const plugins = service()
    await plugins.checkIfDue()
    expect(npm.requests).toEqual([])
    npm.publish(themePackage('midnight', '1.0.0'))
    await install(plugins, 'midnight')
    npm.requests.length = 0
    time += DAY - 1
    await plugins.checkIfDue()
    expect(npm.requests).toEqual([])
    time += 1
    await plugins.checkIfDue()
    // Each by its exact name, and nothing else.
    expect(npm.requests.sort()).toEqual(['midnight/1.0.0', 'midnight/latest'])
    expect((await plugins.list()).checkedAt).toBe(time)
  })
})

describe('pictures', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const publish = (name: string, picture?: Buffer | string) => {
    const theme = themePackage(name, '1.0.0')
    npm.publish({
      ...theme,
      files: {
        ...theme.files,
        ...(picture ? { 'docs/images/default.png': picture } : {}),
      },
    })
  }

  it('reads a package’s picture, installing nothing, and asks only once', async () => {
    publish('midnight', png)
    const plugins = service()
    const shown = { image: `data:image/png;base64,${png.toString('base64')}` }
    expect(await plugins.image('midnight', '1.0.0')).toEqual(shown)
    const asked = npm.requests.length
    expect(await service().image('midnight', '1.0.0')).toEqual(shown)
    expect(npm.requests).toHaveLength(asked)
    expect((await plugins.list()).plugins).toEqual([])
  })

  it('has none for a package without one, or whose file isn’t a PNG', async () => {
    publish('plain')
    publish('odd', '<svg/>')
    expect(await service().image('plain', '1.0.0')).toEqual({ image: null })
    expect(await service().image('odd', '1.0.0')).toEqual({ image: null })
  })

  it('shows nothing from a tampered download', async () => {
    npm.publish({ ...themePackage('trojan', '1.0.0'), tamper: true })
    await expect(service().image('trojan', '1.0.0')).rejects.toMatchObject({
      code: 'plugin_refused',
    })
  })

  it('fetches many, a few at a time', async () => {
    const names = Array.from({ length: 11 }, (_, n) => `theme-${n}`)
    for (const name of names) publish(name, png)
    const plugins = service()
    const found = await Promise.all(names.map((name) => plugins.image(name, '1.0.0')))
    expect(found.every(({ image }) => image !== null)).toBe(true)
  })
})
