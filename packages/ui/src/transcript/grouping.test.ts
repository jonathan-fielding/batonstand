import type { StoredSessionEvent } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { findMatches, findTargets, occurrences } from './find.ts'
import { TRANSCRIPT_FIXTURES } from './fixtures.ts'
import {
  groupRuns,
  layoutTranscript,
  summarize,
  summaryLabel,
  type TranscriptNode,
} from './grouping.ts'
import { buildTranscript, type ToolCall, type TranscriptItem } from './model.ts'
import { plainMarkdown } from './plain-markdown.ts'
import { toolView } from './tools.tsx'

const events = (id: string) => TRANSCRIPT_FIXTURES.find((f) => f.id === id)?.events ?? []
const items = () => buildTranscript(events('agents-and-tasks'))
const calls = (list: readonly TranscriptItem[]) =>
  list.flatMap((item) => (item.kind === 'tool' ? [item.call] : []))

let n = 0
const tool = (name = 'Bash', result: Partial<ToolCall['result']> = {}): TranscriptItem => {
  const id = `call${++n}`
  return {
    kind: 'tool',
    key: id,
    index: n,
    call: { id, name, input: {}, result: { text: '', isError: false, ...result } },
  }
}
const text = (value: string): TranscriptItem => ({
  kind: 'text',
  key: `t${++n}`,
  index: n,
  text: value,
})
const user = (): TranscriptItem => ({
  kind: 'user',
  key: `u${++n}`,
  index: n,
  messageId: `m${n}`,
  text: 'go',
})
const end = (): TranscriptItem => ({ kind: 'turnEnd', key: `r${++n}`, index: n, endedAt: 0 })
const failure = (): TranscriptItem => ({ kind: 'error', key: `e${++n}`, index: n, text: 'no' })

const shape = (nodes: readonly TranscriptNode[]): string[] =>
  nodes.map((node) =>
    node.kind === 'item'
      ? node.item.kind === 'tool'
        ? node.item.call.name
        : node.item.kind
      : node.kind === 'group'
        ? `group(${node.items.length})`
        : `summary(${shape(node.nodes).join(' ')})`,
  )

describe('a turn Claude started by itself', () => {
  it('shows where it started, and folds on its own', () => {
    let at = 0
    const stored = (rawPayload: unknown, turnId: string) =>
      ({
        type: 'agent',
        eventId: `e${at}`,
        sessionIndex: at++,
        receivedAt: 0,
        revertedAt: null,
        rawPayload,
        turnId,
      }) as StoredSessionEvent
    const said = (text: string) => ({
      type: 'assistant',
      message: { content: [{ type: 'text', text }] },
    })
    const bash = (id: string) => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] },
    })
    const transcript = buildTranscript([
      stored({ type: 'system', subtype: 'batonstand_turn_started' }, 'own'),
      stored(bash('a'), 'own'),
      stored(bash('b'), 'own'),
      stored(bash('c'), 'own'),
      stored(said('QA passed'), 'own'),
      stored({ type: 'result', duration_ms: 5 }, 'own'),
    ])
    expect(transcript[0]?.kind).toBe('resumed')
    // Answering a steer that came too late is no background work.
    const steer = buildTranscript([
      stored({ type: 'system', subtype: 'batonstand_turn_started', reason: 'steer' }, 'own'),
      stored(said('Checked the logs'), 'own'),
    ])
    expect(steer.map((item) => item.kind)).toEqual(['text'])
    expect(shape(layoutTranscript(transcript))).toEqual([
      'resumed',
      'summary(Bash Bash Bash)',
      'text',
      'turnEnd',
    ])
  })
})

describe('sub-agents', () => {
  it('puts what a sub-agent says and does inside the call that started it', () => {
    const [counting, reviewing] = calls(items()).filter((call) => call.agent)
    expect(counting?.agent).toMatchObject({
      status: 'completed',
      model: 'claude-haiku-5-5',
      toolUses: 1,
      durationMs: 2200,
      report: 'notes.txt has **2 lines**.',
    })
    expect(counting?.agent?.items.map((item) => item.kind)).toEqual(['text', 'tool'])
    expect(calls(items()).map((call) => call.name)).not.toContain('Read')
    expect(reviewing?.agent).toMatchObject({ status: 'working', background: true })
    expect(reviewing?.agent?.report).toBeUndefined()
  })

  it('takes a background sub-agent’s end from its notification', () => {
    const list = events('agents-and-tasks')
    const id = calls(items()).filter((call) => call.agent)[1]?.id
    const last = list.length
    const ended = buildTranscript([
      ...list,
      {
        type: 'agent',
        eventId: 'n',
        sessionIndex: last,
        receivedAt: 0,
        revertedAt: null,
        rawPayload: {
          type: 'system',
          subtype: 'task_notification',
          tool_use_id: id ?? '',
          status: 'completed',
          summary: 'All 4 pass.',
          usage: { tool_uses: 3, duration_ms: 500 },
        },
      },
    ])
    expect(calls(ended).find((call) => call.id === id)?.agent).toMatchObject({
      status: 'completed',
      report: 'All 4 pass.',
      toolUses: 3,
    })
  })

  it('doesn’t leave a sub-agent working once its turn was cut off', () => {
    const at = (sessionIndex: number, rawPayload: Record<string, string | boolean | object>) => ({
      type: 'agent' as const,
      eventId: `c${sessionIndex}`,
      sessionIndex,
      receivedAt: 0,
      revertedAt: null,
      rawPayload: rawPayload as never,
    })
    const cut = buildTranscript([
      at(0, {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'a', name: 'Agent', input: {} }] },
      }),
      at(1, { type: 'result', is_error: true }),
    ])
    expect(calls(cut)[0]?.agent?.status).toBe('stopped')
  })

  it('names the sub-agent and its model on the card', () => {
    const views = calls(items())
      .filter((call) => call.agent)
      .map((call) => toolView(call))
    expect(views.map((view) => [view.label, view.detail])).toEqual([
      ['Agent • Haiku 5.5', 'Count lines'],
      ['reviewer', 'Review the tests'],
    ])
  })
})

describe('task cards', () => {
  it('says what changed, naming the task by its subject', () => {
    const views = calls(items())
      .filter((call) => call.name.startsWith('Task'))
      .map((call) => toolView(call))
      .map((view) => [view.label, view.detail])
    expect(views).toEqual([
      ['Task created', 'Count the lines'],
      ['Task created', 'Report back'],
      ['Task started', 'Count the lines'],
      ['Task completed', 'Count the lines'],
      ['Task list', '1/2 completed'],
    ])
  })
})

describe('grouping', () => {
  it('groups runs of tool calls, short remarks included', () => {
    expect(shape(groupRuns([tool(), text('Now the tests.'), tool(), text('Done.')]))).toEqual([
      'group(3)',
      'text',
    ])
    expect(shape(groupRuns([tool(), text('x'.repeat(300)), tool()]))).toEqual([
      'Bash',
      'text',
      'Bash',
    ])
  })

  it('keeps plans and questions out of groups', () => {
    expect(shape(groupRuns([tool(), tool('ExitPlanMode'), tool(), tool()]))).toEqual([
      'Bash',
      'ExitPlanMode',
      'group(2)',
    ])
  })

  it('keeps a working sub-agent out of a running turn’s groups', () => {
    const working = tool('Agent')
    if (working.kind === 'tool') working.call.agent = { items: [], status: 'working' }
    expect(shape(layoutTranscript([user(), tool(), working, tool(), tool(), tool()]))).toEqual([
      'user',
      'Bash',
      'Agent',
      'group(2)',
      'Bash',
    ])
  })

  it('keeps the newest of a running turn outside its group', () => {
    expect(shape(layoutTranscript([user(), tool(), tool(), tool()]))).toEqual([
      'user',
      'group(2)',
      'Bash',
    ])
  })

  it('folds a finished turn to the question, the work and the answer', () => {
    const turn = [user(), text('Looking.'), tool(), tool(), tool(), text('Done.'), end()]
    expect(shape(layoutTranscript(turn))).toEqual([
      'user',
      'summary(text group(3))',
      'text',
      'turnEnd',
    ])
  })

  it('shows fewer than three items as they are', () => {
    expect(shape(layoutTranscript([user(), tool(), tool(), text('Done.'), end()]))).toEqual([
      'user',
      'Bash',
      'Bash',
      'text',
      'turnEnd',
    ])
  })

  it('drops the answer from sight when an error came after it', () => {
    const turn = [user(), tool(), tool(), text('Nearly.'), failure(), end()]
    expect(shape(layoutTranscript(turn))).toEqual([
      'user',
      'summary(group(2) text)',
      'error',
      'turnEnd',
    ])
  })

  it('doesn’t make a second fold of a summary that is all one group', () => {
    const turn = [user(), tool(), tool(), tool(), text('Done.'), end()]
    expect(shape(layoutTranscript(turn))[1]).toBe('summary(Bash Bash Bash)')
  })

  it('keeps a working sub-agent in sight after its turn ends', () => {
    const working = tool('Agent')
    if (working.kind === 'tool') working.call.agent = { items: [], status: 'working' }
    expect(shape(layoutTranscript([user(), tool(), working, tool(), text('Ok.'), end()]))).toEqual([
      'user',
      'Bash',
      'Agent',
      'Bash',
      'text',
      'turnEnd',
    ])
  })

  it('sums up what a fold holds', () => {
    const summary = summarize([tool(), tool('Read', { isError: true }), tool('Grep'), text('Hm.')])
    expect(summary.failed).toBe(1)
    expect(summaryLabel(summary)).toBe('3 tool calls, 1 message')
    expect(summaryLabel(summarize(items()))).toContain('2 subagents')
  })

  it('names the server when every call went to one', () => {
    const summary = summarize([
      tool('mcp__linear__get_issue'),
      tool('mcp__linear__get_issue'),
      tool('mcp__linear__list_issues'),
    ])
    expect(summary.server).toEqual({
      name: 'linear',
      calls: [
        ['get_issue', 2],
        ['list_issues', 1],
      ],
    })
    expect(summarize([tool('mcp__batonstand__ListIssues')]).server).toBeUndefined()
  })
})

describe('find', () => {
  const targets = () => findTargets(layoutTranscript(items()))

  it('finds what is folded away, with the folds to open', () => {
    const [match] = findMatches(targets(), 'reading notes.txt')
    expect(match?.target.path.length).toBeGreaterThanOrEqual(2)
    expect(match?.target.path[0]).toMatch(/^t:/)
  })

  it('counts every match, in reading order, ignoring case', () => {
    expect(occurrences('Aa aA', 'aa')).toEqual([0, 3])
    expect(occurrences('anything', '')).toEqual([])
    const found = findMatches(targets(), 'NOTES')
    expect(found.length).toBeGreaterThan(3)
    expect(found[0]?.target.id).toBe('u0')
  })

  it('reaches what a /clear has put away', () => {
    const nodes = layoutTranscript([
      user(),
      text('A pangolin.'),
      end(),
      { kind: 'cleared', key: 'x1', index: 1 },
    ])
    expect(findMatches(findTargets(nodes), 'pangolin')[0]?.target.path).toEqual(['x1'])
  })

  it('reads Markdown as it’s drawn', () => {
    expect(plainMarkdown('## A **bold** [link](https://x.test) and `code_here`')).toBe(
      'A bold link and code_here',
    )
    expect(plainMarkdown('- an _odd_ one\n```ts\nconst a_b = 1\n```')).toBe(
      'an odd one\nconst a_b = 1',
    )
  })
})
