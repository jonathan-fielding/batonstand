import { planFeedbackMessage, type StoredSessionEvent } from '@batonstand/protocol'

/**
 * Hand-written transcripts for the gallery and its snapshot test, in the shapes Claude Code
 * sends (assistant `tool_use` blocks; user `tool_result` blocks with a structured
 * `tool_use_result`). Paths are under /workspace; nothing here comes from a real session.
 */
export interface TranscriptFixture {
  id: string
  title: string
  events: StoredSessionEvent[]
}

const START = Date.UTC(2026, 10, 28, 9, 30, 0)

function builder() {
  const events: StoredSessionEvent[] = []
  let turn = 0
  let tool = 0
  const push = (event: Record<string, unknown>) => {
    const sessionIndex = events.length
    events.push({
      eventId: `ev-${sessionIndex}`,
      sessionIndex,
      receivedAt: START + sessionIndex * 1000,
      revertedAt: null,
      ...event,
    } as StoredSessionEvent)
  }
  const agent = (rawPayload: Record<string, unknown>) =>
    push({ type: 'agent', rawPayload, turnId: `t${turn}`, userMessageId: `m${turn}` })
  /** The call whose sub-agent is speaking, if one is. */
  let parent: string | null = null
  const assistant = (...content: Record<string, unknown>[]) =>
    agent({
      type: 'assistant',
      message: { role: 'assistant', content },
      parent_tool_use_id: parent,
    })
  return {
    events,
    /** A system message of the harness's, such as a background task's end. */
    system: (subtype: string, payload: Record<string, unknown>) =>
      agent({ type: 'system', subtype, ...payload }),
    /** A call that starts a sub-agent, what it then does, and its result. */
    subagent(
      input: Record<string, unknown>,
      does: () => void,
      result?: { text: string; structured?: unknown },
    ) {
      const id = `toolu_${String(++tool).padStart(4, '0')}`
      assistant({ type: 'tool_use', id, name: 'Agent', input })
      parent = id
      does()
      parent = null
      if (!result) return id
      agent({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: id, content: result.text }],
        },
        parent_tool_use_id: null,
        tool_use_result: result.structured,
      })
      return id
    },
    user(message: string) {
      turn++
      push({ type: 'userMessage', id: `m${turn}`, message, state: 'sent', turnId: `t${turn}` })
    },
    /** An assistant message the API failed to produce, as Claude Code reports it. */
    apiError: (error: string, text: string) =>
      agent({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
        parent_tool_use_id: null,
        error,
      }),
    thinking: (thinking: string) => assistant({ type: 'thinking', thinking, signature: '' }),
    text: (text: string) => assistant({ type: 'text', text }),
    /** A tool call and its result; `result` is the text, `structured` Claude Code's extra data. */
    tool(
      name: string,
      input: Record<string, unknown>,
      result?: { text: string; structured?: unknown; isError?: boolean },
    ) {
      const id = `toolu_${String(++tool).padStart(4, '0')}`
      assistant({ type: 'tool_use', id, name, input })
      if (!result) return
      agent({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: id,
              content: result.text,
              is_error: result.isError ?? false,
            },
          ],
        },
        parent_tool_use_id: parent,
        tool_use_result:
          result.structured ?? (result.isError ? `Error: ${result.text}` : undefined),
      })
    },
    result(durationMs: number, failure?: string[]) {
      agent({
        type: 'result',
        subtype: failure ? 'error_during_execution' : 'success',
        is_error: Boolean(failure),
        duration_ms: durationMs,
        num_turns: 1,
        ...(failure ? { errors: failure } : { result: 'Done.' }),
      })
    },
    /** A plain user-role message from the harness, such as the interruption note. */
    userNote: (text: string) =>
      agent({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text }] },
        parent_tool_use_id: null,
      }),
    compact: () =>
      agent({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } }),
  }
}

const MATH =
  'export function add(a: number, b: number) {\n  return a + b\n}\n\nexport function sub(a: number, b: number) {\n  return a - b\n}\n'

function conversation(): TranscriptFixture {
  const s = builder()
  s.user('What does this project do? Keep it short.')
  s.thinking('The user wants a short summary. The README should say what the project is for.')
  s.tool(
    'Read',
    { file_path: '/workspace/README.md' },
    {
      text: '1\t# Demo\n2\t\n3\tA tiny maths library.\n',
      structured: {
        type: 'text',
        file: {
          filePath: '/workspace/README.md',
          content: '# Demo\n\nA tiny maths library.\n',
          numLines: 3,
          startLine: 1,
          totalLines: 3,
        },
      },
    },
  )
  s.text(
    [
      "It's a **tiny maths library**. It exports two functions from `src/math.ts`:",
      '',
      '| Function | Does |',
      '| --- | --- |',
      '| `add` | adds two numbers |',
      '| `sub` | subtracts the second from the first |',
      '',
      'Use it like this:',
      '',
      '```ts',
      "import { add } from './math'",
      '',
      'add(1, 2) // 3',
      '```',
      '',
      '1. Install with `pnpm add demo`.',
      '2. See [the docs](https://example.com/docs) for more.',
      '',
      '> Nothing else is in the repository yet.',
    ].join('\n'),
  )
  s.result(4_900)
  return { id: 'conversation', title: 'Messages, Markdown and thinking', events: s.events }
}

function everyCard(): TranscriptFixture {
  const s = builder()
  s.user('Add a comment to sub, write some notes and check the tests.')
  const todos = [
    { content: 'Find the functions', status: 'in_progress', activeForm: 'Finding the functions' },
    { content: 'Edit sub', status: 'pending', activeForm: 'Editing sub' },
    { content: 'Write notes', status: 'pending', activeForm: 'Writing notes' },
  ]
  s.tool(
    'TodoWrite',
    { todos },
    {
      text: 'Todos have been modified successfully.',
      structured: { oldTodos: [], newTodos: todos },
    },
  )
  s.tool(
    'Grep',
    { pattern: 'function', path: 'src', glob: '*.ts', output_mode: 'content', '-n': true },
    {
      text: 'src/math.ts:1:export function add(a: number, b: number) {\nsrc/math.ts:5:export function sub(a: number, b: number) {',
      structured: {
        mode: 'content',
        numFiles: 1,
        filenames: [],
        content:
          'src/math.ts:1:export function add(a: number, b: number) {\nsrc/math.ts:5:export function sub(a: number, b: number) {',
        numLines: 2,
      },
    },
  )
  s.tool(
    'Glob',
    { pattern: '**/*.test.ts' },
    {
      text: '/workspace/src/math.test.ts',
      structured: {
        filenames: ['/workspace/src/math.test.ts'],
        durationMs: 4,
        numFiles: 1,
        truncated: false,
      },
    },
  )
  s.tool(
    'Read',
    { file_path: '/workspace/src/math.ts', offset: 5, limit: 3 },
    {
      text: '5\texport function sub(a: number, b: number) {\n6\t  return a - b\n7\t}',
      structured: {
        type: 'text',
        file: {
          filePath: '/workspace/src/math.ts',
          content: 'export function sub(a: number, b: number) {\n  return a - b\n}',
          numLines: 3,
          startLine: 5,
          totalLines: 7,
        },
      },
    },
  )
  const started = todos.map((t, n) => ({
    ...t,
    status: n === 0 ? 'completed' : n === 1 ? 'in_progress' : 'pending',
  }))
  s.tool(
    'TodoWrite',
    { todos: started },
    {
      text: 'Todos have been modified successfully.',
      structured: { oldTodos: todos, newTodos: started },
    },
  )
  s.tool(
    'Edit',
    {
      file_path: '/workspace/src/math.ts',
      old_string: '  return a - b',
      new_string: '  // Subtracts b from a.\n  return a - b',
    },
    {
      text: 'The file /workspace/src/math.ts has been updated successfully.',
      structured: {
        filePath: '/workspace/src/math.ts',
        oldString: '  return a - b',
        newString: '  // Subtracts b from a.\n  return a - b',
        originalFile: MATH,
        structuredPatch: [
          {
            oldStart: 3,
            oldLines: 5,
            newStart: 3,
            newLines: 6,
            lines: [
              ' }',
              ' ',
              ' export function sub(a: number, b: number) {',
              '+  // Subtracts b from a.',
              '   return a - b',
              ' }',
            ],
          },
        ],
        userModified: false,
        replaceAll: false,
      },
    },
  )
  s.tool(
    'Edit',
    {
      file_path: '/workspace/README.md',
      old_string: 'A tiny maths library.',
      new_string: 'A tiny maths library, with tests.',
    },
    { text: 'The file /workspace/README.md has been updated successfully.' },
  )
  s.tool(
    'Write',
    {
      file_path: '/workspace/NOTES.md',
      content: '# Notes\n\n- sub has a comment now\n- tests live in src/math.test.ts\n',
    },
    {
      text: 'File created successfully at: /workspace/NOTES.md',
      structured: {
        type: 'create',
        filePath: '/workspace/NOTES.md',
        content: '',
        structuredPatch: [],
        originalFile: null,
      },
    },
  )
  const changelog = Array.from(
    { length: 120 },
    (_, n) => `- Change number ${n + 1} to the library`,
  ).join('\n')
  s.tool(
    'Write',
    { file_path: '/workspace/CHANGELOG.md', content: `# Changelog\n\n${changelog}\n` },
    { text: 'File created successfully at: /workspace/CHANGELOG.md' },
  )
  s.tool(
    'Bash',
    { command: 'pnpm test', description: 'Run the tests' },
    {
      text: ' ✓ src/math.test.ts (2 tests) 3ms\n\n Test Files  1 passed (1)\n      Tests  2 passed (2)',
      structured: {
        stdout:
          ' ✓ src/math.test.ts (2 tests) 3ms\n\n Test Files  1 passed (1)\n      Tests  2 passed (2)',
        stderr: '',
        interrupted: false,
      },
    },
  )
  s.tool(
    'Bash',
    { command: 'cat missing.txt' },
    { text: 'Exit code 1\ncat: missing.txt: No such file or directory', isError: true },
  )
  const finished = todos.map((t) => ({ ...t, status: 'completed' }))
  s.tool(
    'TodoWrite',
    { todos: finished },
    {
      text: 'Todos have been modified successfully.',
      structured: { oldTodos: started, newTodos: finished },
    },
  )
  s.tool(
    'WebSearch',
    { query: 'vitest coverage thresholds' },
    { text: 'Coverage thresholds are set in vitest.config.ts under test.coverage.thresholds.' },
  )
  s.tool(
    'mcp__github__list_issues',
    { owner: 'example', repo: 'demo', state: 'open' },
    { text: '[]' },
  )
  s.text('Done. `sub` has a comment, the notes are written and the tests pass.')
  s.result(83_000)
  return { id: 'every-card', title: 'Every tool card', events: s.events }
}

function failures(): TranscriptFixture {
  const s = builder()
  s.user('Read the config.')
  s.tool(
    'Read',
    { file_path: '/workspace/config.json' },
    { text: 'File does not exist.', isError: true },
  )
  s.tool(
    'Read',
    { file_path: '/workspace/logo.png' },
    { text: '[image]', structured: { type: 'image', file: { base64: '', type: 'image/png' } } },
  )
  s.tool('Bash', { command: 'sleep 600', description: 'Wait for the server' })
  s.compact()
  s.result(12_000, ['The turn was interrupted because the backend restarted.'])
  return { id: 'failures', title: 'Errors, a running call and compaction', events: s.events }
}

function stopped(): TranscriptFixture {
  const s = builder()
  s.user('Run the slow tests.')
  s.tool(
    'Bash',
    { command: 'pnpm test:slow', description: 'Run the slow tests' },
    {
      text: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.",
      isError: true,
    },
  )
  s.userNote('[Request interrupted by user for tool use]')
  s.result(3_100, ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'])
  return { id: 'stopped', title: 'A turn the user stopped', events: s.events }
}

const PLAN = `# Plan: add a greeting file

## Approach
1. Create \`hello.txt\` with the line \`hi\`.
2. Check it with \`cat hello.txt\`.`

const QUESTIONS = [
  {
    question: 'Which greeting should the file contain?',
    header: 'Greeting',
    options: [
      { label: 'hi', description: 'Short and friendly.' },
      { label: 'hello', description: 'A little more formal.' },
    ],
    multiSelect: false,
  },
]

/** Plan cards (approved, changes requested, waiting) and question cards. */
function plansAndQuestions(): TranscriptFixture {
  const s = builder()
  s.user('Add a greeting file. Plan first.')
  s.tool(
    'ExitPlanMode',
    { plan: PLAN },
    { text: planFeedbackMessage('Call it greeting.txt instead.'), isError: true },
  )
  s.tool(
    'ExitPlanMode',
    { plan: PLAN.replaceAll('hello.txt', 'greeting.txt') },
    { text: 'User has approved your plan. You can now start coding.' },
  )
  s.tool(
    'AskUserQuestion',
    { questions: QUESTIONS },
    {
      text: 'Your questions have been answered: "Which greeting should the file contain?"="hello". You can now continue with these answers in mind.',
    },
  )
  s.tool(
    'AskUserQuestion',
    { questions: QUESTIONS },
    { text: 'The user didn’t answer the questions.', isError: true },
  )
  s.result(9_000)
  s.user('Now plan the tests.')
  s.tool('ExitPlanMode', { plan: '# Plan: tests\n\n1. Add a test for the greeting.' })
  s.tool('AskUserQuestion', { questions: QUESTIONS })
  return { id: 'plans-and-questions', title: 'Plans and questions', events: s.events }
}

function notSignedIn(): TranscriptFixture {
  const s = builder()
  s.user('Hello?')
  s.apiError('authentication_failed', 'Not logged in · Please run /login')
  s.result(400, ['Not logged in · Please run /login'])
  return { id: 'not-signed-in', title: 'Claude Code isn’t signed in', events: s.events }
}

function agentsAndTasks(): TranscriptFixture {
  const s = builder()
  s.user('How long are the notes? Keep track as you go.')
  s.tool(
    'TaskCreate',
    { subject: 'Count the lines', description: 'Have an agent read notes.txt.' },
    {
      text: 'Task #1 created successfully: Count the lines',
      structured: { task: { id: '1', subject: 'Count the lines' } },
    },
  )
  s.tool(
    'TaskCreate',
    { subject: 'Report back', description: 'Say how long they are.' },
    {
      text: 'Task #2 created successfully: Report back',
      structured: { task: { id: '2', subject: 'Report back' } },
    },
  )
  s.tool(
    'TaskUpdate',
    { taskId: '1', status: 'in_progress' },
    { text: 'Updated task #1 status', structured: { success: true, taskId: '1' } },
  )
  s.subagent(
    {
      description: 'Count lines',
      subagent_type: 'general-purpose',
      prompt: 'Read notes.txt and reply with the number of lines.',
    },
    () => {
      s.text('Reading notes.txt now.')
      s.tool('Read', { file_path: '/workspace/notes.txt' }, { text: '1\talpha\n2\tbeta' })
    },
    {
      text: 'notes.txt has **2 lines**.',
      structured: {
        status: 'completed',
        content: [{ type: 'text', text: 'notes.txt has **2 lines**.' }],
        resolvedModel: 'claude-haiku-5-5',
        totalToolUseCount: 1,
        totalDurationMs: 2200,
      },
    },
  )
  s.tool(
    'TaskUpdate',
    { taskId: '1', status: 'completed' },
    { text: 'Updated task #1 status', structured: { success: true, taskId: '1' } },
  )
  s.tool(
    'TaskList',
    {},
    {
      text: '#1 [completed] Count the lines\n#2 [pending] Report back',
      structured: {
        tasks: [
          { id: '1', subject: 'Count the lines', status: 'completed', blockedBy: [] },
          { id: '2', subject: 'Report back', status: 'pending', blockedBy: [] },
        ],
      },
    },
  )
  s.text('The notes are two lines long.')
  s.result(9400)
  s.user('Look over the tests as well.')
  s.subagent(
    { description: 'Review the tests', subagent_type: 'reviewer', run_in_background: true },
    () => s.tool('Bash', { command: 'ls test' }, { text: 'math.test.ts' }),
    { text: 'Async agent launched.', structured: { status: 'async_launched' } },
  )
  s.tool('Bash', { command: 'git status' }, { text: 'clean' })
  s.tool('Bash', { command: 'git log -1' }, { text: 'f10a996' })
  s.tool('Bash', { command: 'pnpm test' })
  return { id: 'agents-and-tasks', title: 'Sub-agents, tasks and a running turn', events: s.events }
}

export const TRANSCRIPT_FIXTURES: TranscriptFixture[] = [
  conversation(),
  everyCard(),
  failures(),
  stopped(),
  notSignedIn(),
  plansAndQuestions(),
  agentsAndTasks(),
]
