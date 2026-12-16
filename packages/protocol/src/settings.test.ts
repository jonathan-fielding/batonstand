import { describe, expect, it } from 'vitest'
import { repoEnvironmentSetting } from './environment.ts'
import { mergeMethodSetting } from './github.ts'
import { readSetting, settingDefinition } from './settings.ts'

const accepts = (key: string, value: unknown) =>
  settingDefinition(key)?.schema.safeParse(value).success

describe('the settings registry', () => {
  it('gives a setting’s default when nothing, or something else, is stored', () => {
    expect(readSetting('artifacts.enabled', undefined)).toBe(true)
    expect(readSetting('git.archiveOnMerge', 'yes')).toBe(false)
    expect(readSetting('chat.followUpBehavior', null)).toBe('queue')
    expect(readSetting('git.branchPrefix', 3)).toBe('')
    expect(readSetting('updates.skippedVersion', null)).toBeNull()
  })

  it('keeps what can be used of a stored value', () => {
    expect(readSetting('terminal.scrollback', 12)).toBe(500)
    expect(readSetting('artifacts.disabledTemplates', ['a', 1])).toEqual(['a'])
    expect(readSetting('environment.variables', { A: '1', B: 2 })).toEqual({ A: '1' })
    expect(readSetting('keyboard.shortcuts', { 'zen-mode': 'Cmd+J', nonsense: 'Cmd+K' })).toEqual({
      'zen-mode': 'Cmd+J',
    })
  })

  it('refuses to store the wrong kind of value', () => {
    expect(accepts('artifacts.enabled', 'false')).toBe(false)
    expect(accepts('appearance.mode', 'sepia')).toBe(false)
    expect(accepts('chat.newChatEffort', '')).toBe(true)
    expect(accepts('updates.skippedVersion', null)).toBe(true)
  })

  it('knows the keys kept for each repository', () => {
    expect(accepts(repoEnvironmentSetting('r1'), { A: '1' })).toBe(true)
    expect(accepts(repoEnvironmentSetting('r1'), 'A=1')).toBe(false)
    expect(accepts(mergeMethodSetting('Acme/Widgets'), 'squash')).toBe(true)
    expect(readSetting(mergeMethodSetting('acme/widgets'), 'octopus')).toBeNull()
  })

  it('leaves other keys alone', () => {
    expect(settingDefinition('e2e.check')).toBeUndefined()
    expect(settingDefinition('toString')).toBeUndefined()
  })
})

describe('git identity', () => {
  it('needs a name and an email address', async () => {
    const { GitIdentity } = await import('./intro.ts')
    expect(GitIdentity.safeParse({ name: 'Ada', email: 'ada@example.com' }).success).toBe(true)
    expect(GitIdentity.safeParse({ name: ' ', email: 'ada@example.com' }).success).toBe(false)
    expect(GitIdentity.safeParse({ name: 'Ada', email: 'ada' }).success).toBe(false)
  })
})
