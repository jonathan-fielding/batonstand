import type { StoredSessionEvent } from '@batonstand/protocol'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { countChanges, diffHunks } from './DiffView.tsx'
import { TRANSCRIPT_FIXTURES } from './fixtures.ts'
import { languageFor, languageForPath } from './highlight.ts'
import { Markdown, MarkdownImages } from './Markdown.tsx'
import { buildTranscript, resultText, sameValue, type ToolCall } from './model.ts'
import { formatDuration, Transcript } from './Transcript.tsx'
import { genericDetail, humanToolName, parseAnswers, todoChange, toolView } from './tools.tsx'
import { formatCost, formatTokens } from './usage-format.ts'

const fixture = (id: string) => {
  const found = TRANSCRIPT_FIXTURES.find((f) => f.id === id)
  if (!found) throw new Error(id)
  return found
}
const tools = (id: string) =>
  buildTranscript(fixture(id).events).flatMap((item) => (item.kind === 'tool' ? [item.call] : []))
const labelOf = (call: ToolCall) => toolView(call).label
const call = (
  name: string,
  input: Record<string, unknown>,
  result?: ToolCall['result'],
): ToolCall => ({
  id: 'x',
  name,
  input,
  result,
})

describe('buildTranscript', () => {
  it('pairs each tool call with its result and keeps the order', () => {
    const items = buildTranscript(fixture('conversation').events)
    expect(items.map((i) => i.kind)).toEqual(['user', 'thinking', 'tool', 'text', 'turnEnd'])
    const read = items[2]
    expect(read?.kind === 'tool' && read.call.result?.structured).toMatchObject({ type: 'text' })
  })

  it('shows failed turns as errors, leaves calls without results running, marks compaction', () => {
    const items = buildTranscript(fixture('failures').events)
    expect(items.map((i) => i.kind)).toEqual([
      'user',
      'tool',
      'tool',
      'tool',
      'compact',
      'error',
      'turnEnd',
    ])
    const running = items[3]
    expect(running?.kind === 'tool' && running.call.result).toBeUndefined()
  })

  it('marks a /clear, and puts away what came before it', () => {
    const before = fixture('conversation').events
    const at = before.length + 100
    const events = [
      ...before,
      {
        type: 'userMessage',
        eventId: 'clear',
        id: 'clear',
        message: '/clear',
        state: 'sent',
        turnId: 'clearing',
        sessionIndex: at,
        receivedAt: 0,
        revertedAt: null,
      },
      {
        type: 'agent',
        eventId: 'cleared',
        turnId: 'clearing',
        rawPayload: { type: 'result', subtype: 'success', is_error: false, result: '' },
        sessionIndex: at + 1,
        receivedAt: 0,
        revertedAt: null,
      },
    ] as StoredSessionEvent[]
    expect(buildTranscript(events).map((i) => i.kind)).toEqual([
      'user',
      'thinking',
      'tool',
      'text',
      'turnEnd',
      'cleared',
    ])
    const markup = renderToStaticMarkup(<Transcript events={events} />)
    expect(markup).toContain('Show earlier messages')
    expect(markup).not.toContain('data-testid="user-message"')
  })

  it('skips reverted events, sub-agent messages and queued messages until they’re sent', () => {
    const events = fixture('conversation').events.map((e, n) =>
      n === 1 ? { ...e, revertedAt: 1 } : e,
    )
    events.push({
      type: 'userMessage',
      eventId: 'q',
      id: 'q',
      message: 'later',
      state: 'queued',
      sessionIndex: 99,
      receivedAt: 0,
      revertedAt: null,
    })
    events.push({
      type: 'agent',
      eventId: 's',
      sessionIndex: 100,
      receivedAt: 0,
      revertedAt: null,
      rawPayload: {
        type: 'assistant',
        parent_tool_use_id: 'toolu_1',
        message: { content: [{ type: 'text', text: 'sub' }] },
      },
    })
    const items = buildTranscript(events)
    expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'text', 'turnEnd'])

    // Once it's sent (same id), it shows where it was sent, as sent (edits included).
    events.push({
      type: 'userMessage',
      eventId: 'q-sent',
      id: 'q',
      message: 'later, edited',
      state: 'sent',
      turnId: 't9',
      sessionIndex: 101,
      receivedAt: 0,
      revertedAt: null,
    })
    const sent = buildTranscript(events)
    expect(sent.filter((i) => i.kind === 'user')).toHaveLength(2)
    expect(sent.at(-1)).toMatchObject({ text: 'later, edited', index: 101 })
    expect(sent.at(-1)).not.toHaveProperty('steered')
  })

  it('reads tool result content as text', () => {
    expect(resultText('plain')).toBe('plain')
    expect(
      resultText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]),
    ).toBe('a\n[image]\nb')
  })
})

describe('tool cards', () => {
  it('labels every card in the fixture', () => {
    expect(tools('every-card').map(labelOf)).toEqual([
      'Todo list created',
      "Search for 'function' in src (include: *.ts)",
      'Glob',
      'Read 3 lines',
      'Todo completed',
      'Edit',
      'Edit',
      'Write 4 lines',
      'Write 122 lines',
      'Run the tests',
      'Bash',
      'Todo list completed',
      'websearch',
      'List issues',
    ])
  })

  it('labels reads by their state', () => {
    expect(tools('failures').map(labelOf)).toEqual(['Read', 'Read image', 'Wait for the server'])
    expect(labelOf(call('Read', { file_path: '/a.ts' }))).toBe('Reading')
    // Without a structured result, the line count comes from the `cat -n` text.
    expect(
      labelOf(call('Read', { file_path: '/a.ts' }, { text: '1\ta\n2\tb', isError: false })),
    ).toBe('Read 2 lines')
    expect(
      toolView(
        call(
          'Read',
          { file_path: '/a.png' },
          { text: '', isError: false, structured: { type: 'image' } },
        ),
      ).body,
    ).toBeUndefined()
  })

  it('describes todo changes', () => {
    const todo = (status: string, content = 'A') => ({
      content,
      status,
      activeForm: `${content}ing`,
    })
    const change = (oldTodos: unknown[], newTodos: unknown[]) =>
      todoChange(
        call(
          'TodoWrite',
          { todos: newTodos },
          { text: '', isError: false, structured: { oldTodos, newTodos } },
        ),
      )
    expect(change([], [todo('pending'), todo('pending', 'B')])).toMatchObject({
      label: 'Todo list created',
      detail: '2 todos',
    })
    expect(
      change([todo('pending'), todo('pending', 'B')], [todo('in_progress'), todo('pending', 'B')]),
    ).toMatchObject({
      label: 'Todo started',
      detail: '1. Aing',
    })
    expect(
      change(
        [todo('in_progress'), todo('pending', 'B')],
        [todo('completed'), todo('pending', 'B')],
      ),
    ).toMatchObject({
      label: 'Todo completed',
      detail: '1. A',
    })
    expect(change([todo('in_progress')], [todo('completed')])).toMatchObject({
      label: 'Todo list completed',
      detail: '1/1 completed',
    })
  })

  it('names generic tools and picks their detail', () => {
    expect(humanToolName('mcp__linear__get_issue')).toBe('Get issue')
    expect(humanToolName('mcp__batonstand__UpdateRepositorySettings')).toBe(
      'Update repository settings',
    )
    expect(humanToolName('ToolSearch')).toBe('Search tools')
    expect(humanToolName('NotebookEdit')).toBe('notebookedit')
    expect(genericDetail({ limit: 3, url: 'https://example.com' })).toBe('https://example.com')
    expect(genericDetail({})).toBeUndefined()
    expect(genericDetail({ a: 'x'.repeat(300) })).toHaveLength(200)
  })

  it('falls back to the generic card when a tool’s card throws', () => {
    const bad = call(
      'Grep',
      {},
      { text: '', isError: false, structured: { mode: 'content', content: 7 } },
    )
    Object.defineProperty(bad.input, 'pattern', {
      get: () => {
        throw new Error('boom')
      },
    })
    expect(labelOf(bad)).toBe('grep')
  })

  it('counts an edit’s changes from old and new text when there is no patch', () => {
    expect(countChanges(diffHunks('a\nb\n', 'a\nc\nd\n'))).toEqual({ added: 2, removed: 1 })
  })
})

describe('rendering', () => {
  it('renders every fixture, collapsed, without failing', () => {
    for (const { events } of TRANSCRIPT_FIXTURES) {
      const html = renderToStaticMarkup(<Transcript events={events} formatTime={() => '09:30'} />)
      expect(html).toContain('data-testid="user-message"')
      expect(html).not.toContain('data-testid="diff"')
    }
    const html = renderToStaticMarkup(
      <Transcript events={fixture('conversation').events} formatTime={() => '09:30'} />,
    )
    expect(html).toContain('<strong>tiny maths library</strong>')
    expect(html).toContain('<table')
    expect(html).toContain('4.9s · <time')
  })

  it('formats durations and finds languages', () => {
    expect(formatDuration(4_900)).toBe('4.9s')
    expect(formatDuration(83_000)).toBe('1m 23s')
    expect(formatDuration(3_720_000)).toBe('1h 02m')
    expect(languageFor('TS')).toBe('typescript')
    expect(languageForPath('/a/b/Component.tsx')).toBe('tsx')
    expect(languageForPath('/a/Makefile')).toBeUndefined()
  })
})

it('leaves no-newline markers out of computed diffs', () => {
  const lines = diffHunks('a', 'b').flatMap((h) => h.lines)
  expect(lines).toEqual(['-a', '+b'])
})

it('shows a stopped turn as stopped, not as errors', () => {
  const items = buildTranscript(fixture('stopped').events)
  expect(items.map((i) => i.kind)).toEqual(['user', 'tool', 'stopped', 'turnEnd'])
  const bash = items[1]
  expect(bash?.kind === 'tool' && bash.call.result).toMatchObject({ isError: false, stopped: true })
})

it('explains a sign-in failure once, with how to fix it', () => {
  const items = buildTranscript(fixture('not-signed-in').events)
  expect(items.map((i) => i.kind)).toEqual(['user', 'error', 'turnEnd'])
  const error = items[1]
  expect(error?.kind === 'error' && error.text).toBe(
    'Claude Code couldn’t sign in (Not logged in · Please run /login). To fix it, run `claude` in Terminal and sign in with /login, or add an Anthropic API key in Settings.',
  )
})

it('points at the API key when that is what was refused', async () => {
  const { apiErrorText } = await import('./model.ts')
  expect(apiErrorText('authentication_failed', 'Invalid API key · Fix external API key')).toBe(
    'Claude Code couldn’t sign in (Invalid API key · Fix external API key). Check or remove the Anthropic API key in Settings (or the ANTHROPIC_API_KEY your shell sets), or run `claude` in Terminal and sign in with /login.',
  )
  expect(apiErrorText('billing_error', '')).toContain('billing problem (billing_error)')
  expect(apiErrorText('rate_limit', 'Slow down')).toBe('Claude ran into an error (Slow down).')
})

describe('plan and question cards', () => {
  const statusText = (c: ToolCall) => renderToStaticMarkup(<div>{toolView(c).status}</div>)
  const bodyText = (c: ToolCall) => renderToStaticMarkup(<div>{toolView(c).body?.()}</div>)

  it('shows a plan open, with its state and any feedback', () => {
    const planCalls = tools('plans-and-questions').filter((c) => c.name === 'ExitPlanMode')
    const [changes, approved] = planCalls
    expect(planCalls.map(labelOf)).toEqual(['Propose plan', 'Propose plan', 'Propose plan'])
    expect(toolView(changes as ToolCall).defaultOpen).toBe(true)
    expect(statusText(changes as ToolCall)).toContain('Changes requested')
    expect(bodyText(changes as ToolCall)).toContain('Call it greeting.txt instead.')
    expect(bodyText(changes as ToolCall)).toContain('Copy plan')
    expect(statusText(approved as ToolCall)).toContain('Approved')
    expect(statusText(planCalls[2] as ToolCall)).toContain('Awaiting approval')
  })

  it('shows questions with their answers, or why there are none', () => {
    const asks = tools('plans-and-questions').filter((c) => c.name === 'AskUserQuestion')
    expect(asks.map(labelOf)).toEqual(['User input', 'User input', 'User input'])
    const [answered, unanswered, waiting] = asks as [ToolCall, ToolCall, ToolCall]
    expect(statusText(answered)).toContain('Answered')
    expect(bodyText(answered)).toContain('Which greeting should the file contain?')
    expect(bodyText(answered)).toContain('hello')
    expect(statusText(unanswered)).toContain('Not answered')
    expect(toolView(unanswered).body).toBeUndefined()
    expect(statusText(waiting)).toContain('Awaiting response')
    expect(
      statusText(
        call('AskUserQuestion', answered.input, { text: '', isError: true, stopped: true }),
      ),
    ).toContain('Cancelled')
  })

  it('takes the plan from the plan file when ExitPlanMode comes without it', () => {
    const base = { eventId: '', receivedAt: 0, revertedAt: null, type: 'agent' as const }
    const use = (n: number, name: string, input: Record<string, unknown>) =>
      ({
        ...base,
        eventId: `p${n}`,
        sessionIndex: n,
        rawPayload: {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: `u${n}`, name, input }] },
        },
      }) as unknown as StoredSessionEvent
    const file = '/Users/me/.claude/plans/tidy-otter.md'
    const items = buildTranscript([
      use(0, 'Write', { file_path: file, content: '# Plan\n\nUse hello.txt' }),
      use(1, 'Write', { file_path: '/workspace/docs/plans/mine.md', content: 'not this' }),
      use(2, 'Edit', { file_path: file, old_string: 'hello', new_string: 'greeting' }),
      use(3, 'ExitPlanMode', {}),
    ])
    const exit = items.flatMap((i) => (i.kind === 'tool' ? [i.call] : [])).at(-1)
    expect(exit?.input.plan).toBe('# Plan\n\nUse greeting.txt')
    // Approved, the result carries the plan too.
    const approved = call(
      'ExitPlanMode',
      {},
      {
        text: 'User has approved your plan.',
        isError: false,
        structured: { plan: '# From the result' },
      },
    )
    expect(renderToStaticMarkup(<div>{toolView(approved).body?.()}</div>)).toContain(
      'From the result',
    )
  })

  it('reads the answers Claude Code reports back', () => {
    expect(
      parseAnswers('Your questions have been answered: "A?"="x, y", "B \\"q\\"?"="z". Go.'),
    ).toEqual({ 'A?': 'x, y', 'B \\"q\\"?': 'z' })
  })

  it('doesn’t show a plan’s feedback as a failure', () => {
    const html = renderToStaticMarkup(
      <Transcript events={fixture('plans-and-questions').events} formatTime={() => '09:30'} />,
    )
    expect(html).not.toContain('role="alert"')
  })
})

describe('changed files', () => {
  const file = (path: string, linesAdded = 1, linesRemoved = 0) => ({
    path,
    status: 'M',
    linesAdded,
    linesRemoved,
    isBinary: false,
  })
  const stored = (event: Record<string, unknown>, sessionIndex: number) =>
    ({ sessionIndex, receivedAt: 0, revertedAt: null, ...event }) as StoredSessionEvent
  const sent = (turnId: string, index: number) =>
    stored(
      { type: 'userMessage', eventId: `u${turnId}`, id: turnId, message: turnId, state: 'sent' },
      index,
    )
  const ended = (turnId: string, index: number) =>
    stored({ type: 'agent', eventId: `r${turnId}`, turnId, rawPayload: { type: 'result' } }, index)
  const checkpoint = (
    turnId: string,
    index: number,
    diff?: ReturnType<typeof file>[],
    checkpointType = 'end',
  ) =>
    stored({ type: 'checkpointCreated', eventId: `c${index}`, turnId, checkpointType, diff }, index)

  it('shows each turn’s files above its end line, however late the checkpoint arrives', () => {
    const items = buildTranscript([
      sent('t1', 0),
      checkpoint('t1', 1, undefined, 'start'),
      ended('t1', 2),
      // The next message was already queued and sent.
      sent('t2', 3),
      checkpoint('t1', 4, [file('a.ts')]),
      ended('t2', 5),
      checkpoint('t2', 6, []),
    ])
    expect(items.map((i) => i.kind)).toEqual(['user', 'changes', 'turnEnd', 'user', 'turnEnd'])
  })

  it('marks the files whose changes were undone', () => {
    const revert = stored(
      {
        type: 'agent',
        eventId: 'v',
        rawPayload: {
          type: 'system',
          subtype: 'batonstand_file_reverted',
          path: 'a.ts',
          reverted_turn_id: 't1',
        },
      },
      3,
    )
    const events = [
      sent('t1', 0),
      ended('t1', 1),
      checkpoint('t1', 2, [file('a.ts'), file('b.ts')]),
      revert,
    ]
    const items = buildTranscript(events)
    expect(items.map((i) => i.kind)).toEqual(['user', 'changes', 'turnEnd', 'fileReverted'])
    expect(items[1]).toMatchObject({ turnId: 't1', undone: ['a.ts'] })
    const html = renderToStaticMarkup(<Transcript events={events} onUndoFile={() => {}} />)
    expect(html).not.toContain('Undo changes to a.ts')
    expect(html).toContain('Undo changes to b.ts')
  })

  it('offers rewind and undo only where they’re possible', () => {
    const steered = stored(
      { type: 'userMessage', eventId: 's', id: 's', message: 's', state: 'sent', steered: true },
      1,
    )
    const events = [sent('t1', 0), steered, ended('t1', 2), checkpoint('t1', 3, [file('a.ts')])]
    const read = renderToStaticMarkup(<Transcript events={events} />)
    expect(read).not.toContain('Rewind to this message')
    expect(read).not.toContain('Undo changes')
    const html = renderToStaticMarkup(<Transcript events={events} onRewind={() => {}} />)
    expect(html.match(/aria-label="Rewind to this message"/g)).toHaveLength(1)
  })

  const render = (files: ReturnType<typeof file>[]) =>
    renderToStaticMarkup(<Transcript events={[ended('t1', 0), checkpoint('t1', 1, files)]} />)

  it('shows up to three files, each with its counts', () => {
    const html = render([file('src/a.ts', 3, 1), file('b.ts'), file('c.ts')])
    expect(html).toContain('aria-label="3 changed files"')
    expect(html).toContain('title="src/a.ts"')
    expect(html).toContain('>a.ts<')
    expect(html).toContain('+3')
    expect(html).not.toContain('more')
  })

  it('shows two of more than three, and the totals of the rest', () => {
    const html = render([file('a'), file('b'), file('c', 5, 2), file('d', 7, 3)])
    expect(html).toContain('+2 more')
    expect(html).toContain('aria-label="Show 2 more changed files"')
    expect(html).not.toContain('title="c"')
    expect(html.replaceAll(/<[^>]+>/g, '')).toContain('+12 −5')
  })
})

describe('pictures in Markdown', () => {
  const render = (text: string, withApp = true) =>
    renderToStaticMarkup(
      withApp ? (
        <MarkdownImages value={(src, alt) => <i data-src={src}>{alt}</i>}>
          <Markdown text={text} />
        </MarkdownImages>
      ) : (
        <Markdown text={text} />
      ),
    )

  it('has the app show a path or file: address, which the page can’t load itself', () => {
    expect(render('![Shot](/Users/me/work/.context/shot.png)')).toContain(
      '<i data-src="/Users/me/work/.context/shot.png">Shot</i>',
    )
    expect(render('![Shot](file:///Users/me/shot.png)')).toContain(
      'data-src="file:///Users/me/shot.png"',
    )
    expect(render('![Shot](/Users/me/shot.png)')).not.toContain('<img')
  })

  it('shows its description without the app', () => {
    expect(render('![Shot](/Users/me/shot.png)', false)).toContain('>Shot</span>')
  })
})

describe('usage', () => {
  it('writes tokens and costs shortly', () => {
    expect([950, 1000, 56_421, 200_000, 999_999, 1_250_000].map(formatTokens)).toEqual([
      '950',
      '1k',
      '56.4k',
      '200k',
      '1M',
      '1.3M',
    ])
    expect([0.0045, 0.042, 12.3].map(formatCost)).toEqual(['<$0.01', '$0.04', '$12.30'])
  })
})

describe('sameValue', () => {
  it('tells items apart only by what they say', () => {
    const events = TRANSCRIPT_FIXTURES.flatMap((fixture) => [fixture.events])
    for (const list of events) {
      const [once, again] = [buildTranscript(list), buildTranscript(list)]
      expect(once.every((item, n) => sameValue(item, again[n]))).toBe(true)
    }
    expect(sameValue({ files: ['a'], undone: [] }, { files: ['a'], undone: ['a'] })).toBe(false)
    expect(sameValue({ result: undefined }, { result: { text: '' } })).toBe(false)
  })
})
