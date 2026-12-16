import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { settingDefinition } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '../../../..')

/** Every source file under a folder that isn't a test. */
function sources(folder: string): string[] {
  return readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => !file.split('/').some((part) => part === 'node_modules' || part === 'dist'))
    .map((file) => join(folder, file))
}

const read = (file: string) => readFileSync(join(root, file), 'utf8')

/** Settings with no row of their own: another control in Settings changes them. */
const SET_ELSEWHERE: Record<string, string> = {
  DISABLED_TEMPLATES_SETTING: 'the Artifacts page enables and disables each template',
  CLAUDE_DEFAULT_MODEL_SETTING: 'Claude Code says which model it uses; the app only remembers it',
  INTRO_DONE_SETTING:
    'finishing or skipping the introduction sets it; Help → Welcome opens it again',
  GITHUB_SOURCE_SETTING: 'choosing how to sign in to GitHub sets it',
}

describe('settings', () => {
  const code = ['packages', 'apps'].flatMap((folder) => sources(folder))
  const declared = code.flatMap((file) =>
    [...read(file).matchAll(/export const ([A-Z_]+_SETTING)\s*=\s*'([^']+)'/g)].map((match) => ({
      name: match[1] ?? '',
      key: match[2] ?? '',
      file,
    })),
  )
  const controls = sources('apps/desktop/src/renderer/src').map(read).join('\n')

  it('finds the settings', () => {
    expect(declared.length).toBeGreaterThan(20)
  })

  it.each(declared.map((setting) => [setting.name, setting] as const))(
    '%s has a control in Settings',
    (name, setting) => {
      if (SET_ELSEWHERE[name]) return
      expect(
        new RegExp(`\\b${name}\\b`).test(controls),
        `${setting.key} (${relative('.', setting.file)}) is read but nothing in Settings changes it`,
      ).toBe(true)
    },
  )

  it.each(declared.map((setting) => [setting.name, setting.key]))(
    '%s is in the settings registry',
    (_, key) => {
      expect(settingDefinition(key), `add ${key} to protocol/src/settings.ts`).toBeDefined()
    },
  )

  it('reads every setting through a named constant', () => {
    const plain = code
      .filter((file) => !file.startsWith('packages/protocol'))
      .flatMap((file) =>
        [...read(file).matchAll(/getSetting\(\s*'([^']+)'/g)].map(
          (match) => `${file}: ${match[1]}`,
        ),
      )
    expect(plain).toEqual([])
  })
})
