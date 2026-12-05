import type { Options, query } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { offeredCommands, slashCommands } from './slash-commands.ts'

const command = (name: string, extra: object = {}) => ({
  name,
  description: `About ${name}`,
  argumentHint: '',
  ...extra,
})

describe('slash commands', () => {
  it('leaves out Claude Code’s plumbing and removed commands', () => {
    const offered = offeredCommands([
      command('compact', { builtin: true }),
      command('__remote-workflow'),
      command('workflow-launch-exec'),
      command('agents', { description: '(removed) Ask Claude instead' }),
    ])
    expect(offered.map((one) => one.name)).toEqual(['compact'])
  })

  it('leaves out Claude Code’s own that do nothing here, not others of the same name', () => {
    const offered = offeredCommands([
      ...[
        'model',
        'effort',
        'config',
        'color',
        'focus',
        'rename',
        'heapdump',
        'extra-usage',
        'loop',
        'batch',
      ].map((name) => command(name, { builtin: true })),
      command('model', { description: 'A skill of mine' }),
    ])
    expect(offered).toEqual([{ name: 'model', description: 'A skill of mine', argumentHint: '' }])
  })

  it('lists Claude Code’s own where a name is shared', () => {
    const offered = offeredCommands([
      command('review', { description: 'Mine' }),
      command('review', { description: 'Built in', builtin: true, aliases: ['r'] }),
    ])
    expect(offered).toEqual([
      { name: 'review', description: 'Built in', argumentHint: '', aliases: ['r'] },
    ])
  })

  it('asks Claude Code where the chat would run, sending nothing', async () => {
    let asked: Options | undefined
    let closed = false
    const fake = (({ options }: { options: Options }) => {
      asked = options
      return {
        supportedCommands: async () => [command('init')],
        close: () => {
          closed = true
        },
      }
    }) as unknown as typeof query
    const commands = await slashCommands({ cwd: '/work', query: fake })
    expect(commands.map((one) => one.name)).toEqual(['init'])
    expect(asked).toMatchObject({
      cwd: '/work',
      settingSources: ['user', 'project', 'local'],
      persistSession: false,
    })
    expect(closed).toBe(true)
  })
})
