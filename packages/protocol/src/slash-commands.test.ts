import { describe, expect, it } from 'vitest'
import { leadingCommand, sinceCleared } from './slash-commands.ts'

const said = (message: string, extra: object = {}) => ({
  type: 'userMessage',
  state: 'sent',
  message,
  revertedAt: null,
  ...extra,
})

describe('slash commands', () => {
  it('reads the command a message starts with, which a path isn’t', () => {
    expect(leadingCommand('/compact keep the plan')).toBe('compact')
    expect(leadingCommand('/rea:trace_crash (MCP) now')).toBe('rea:trace_crash')
    expect(leadingCommand('/usr/bin is missing')).toBeUndefined()
    expect(leadingCommand('see /compact')).toBeUndefined()
  })

  it('keeps what came after the last /clear that was sent and not taken back', () => {
    const after = said('after')
    expect(sinceCleared([said('before'), said('/clear'), after])).toEqual([after])
    const waiting = [said('before'), said('/clear', { state: 'queued' }), after]
    expect(sinceCleared(waiting)).toEqual(waiting)
    const takenBack = [said('before'), said('/reset', { revertedAt: 1 }), after]
    expect(sinceCleared(takenBack)).toEqual(takenBack)
  })
})
