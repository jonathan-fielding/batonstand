import { describe, expect, it } from 'vitest'
import { commandQuery, matchingCommands } from './commands.ts'

const command = (name: string, description = '', aliases?: string[]) => ({
  name,
  description,
  argumentHint: '',
  ...(aliases && { aliases }),
})

const commands = [
  command('security-review', 'Look for security holes'),
  command('compact', 'Summarize the conversation'),
  command('code-review', 'Review the diff', ['review']),
  command('clear', 'Start again', ['reset']),
  command('rea:trace_crash (MCP)', 'Follow a crash'),
]
const names = (query: string) => matchingCommands(query, commands).map((one) => one.name)

describe('the / menu', () => {
  it('opens for a slash that starts the message, not for a path', () => {
    expect(commandQuery('/')).toBe('')
    expect(commandQuery('/com')).toBe('com')
    expect(commandQuery('/compact now')).toBeUndefined()
    expect(commandQuery('/usr/bin')).toBeUndefined()
    expect(commandQuery('see /com')).toBeUndefined()
  })

  it('lists every command by name when nothing is typed', () => {
    expect(names('')).toEqual([
      'clear',
      'code-review',
      'compact',
      'rea:trace_crash (MCP)',
      'security-review',
    ])
  })

  it('puts names that begin with what’s typed first', () => {
    expect(names('co')).toEqual(['code-review', 'compact'])
    expect(names('review')).toEqual(['code-review', 'security-review'])
  })

  it('finds commands by alias, part of a name, scattered letters and description', () => {
    expect(names('reset')).toEqual(['clear'])
    expect(names('trace')).toEqual(['rea:trace_crash (MCP)'])
    expect(names('cpt')).toEqual(['compact'])
    expect(names('conversation')).toEqual(['compact'])
  })
})
