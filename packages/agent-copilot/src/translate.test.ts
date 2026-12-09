import { describe, expect, it } from 'vitest'
import { oldAndNew, REJECTED_TOOL, Translator } from './translate.ts'

function run(servers: string[] = ['batonstand']) {
  // biome-ignore lint/suspicious/noExplicitAny: test messages are checked by shape
  const out: any[] = []
  const translator = new Translator({
    sessionId: 's1',
    servers,
    model: () => 'claude-sonnet-5.5',
    emit: (payload) => out.push(payload),
  })
  return { translator, out }
}

// biome-ignore lint/suspicious/noExplicitAny: test messages are checked by shape
const blocks = (message: any) => message.message.content

describe('Translator', () => {
  it('turns words, tools and the end of a turn into Claude-shaped messages', () => {
    const { translator, out } = run()
    translator.update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Let me ' },
    })
    translator.update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'look.' },
    })
    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      title: 'ls',
      kind: 'execute',
      rawInput: { command: 'ls', description: 'List files' },
    })
    translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: 'a.txt\n<shellId: 0 completed with exit code 0>' },
        },
      ],
      rawOutput: {
        content: 'a.txt\n<shellId: 0 completed with exit code 0>',
        contents: [{ type: 'shell_exit', exitCode: 0 }],
      },
    })
    translator.update({ sessionUpdate: 'usage_update', used: 1000, size: 200000 })
    translator.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Done' },
    })
    translator.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '.' },
    })
    translator.finish({
      stopReason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 7, cachedReadTokens: 60, cachedWriteTokens: 30 },
      durationMs: 1234,
    })

    expect(out.map((m) => m.type)).toEqual([
      'assistant',
      'assistant',
      'user',
      'assistant',
      'result',
    ])
    expect(blocks(out[0])).toEqual([{ type: 'thinking', thinking: 'Let me look.' }])
    expect(blocks(out[1])).toEqual([
      {
        type: 'tool_use',
        id: 'c1',
        name: 'Bash',
        input: { command: 'ls', description: 'List files' },
      },
    ])
    expect(blocks(out[2])).toEqual([
      { type: 'tool_result', tool_use_id: 'c1', content: 'a.txt', is_error: false },
    ])
    expect(blocks(out[3])).toEqual([{ type: 'text', text: 'Done.' }])
    expect(out[3].message.usage).toEqual({ input_tokens: 1000 })
    expect(out[4]).toMatchObject({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Done.',
      duration_ms: 1234,
      usage: {
        input_tokens: 10,
        output_tokens: 7,
        cache_read_input_tokens: 60,
        cache_creation_input_tokens: 30,
      },
      modelUsage: { 'claude-sonnet-5.5': { contextWindow: 200000 } },
    })
  })

  it('names tools the way the transcript knows them', () => {
    const { translator, out } = run(['batonstand', 'my-server'])
    const call = (toolCallId: string, title: string, kind: string, rawInput: unknown) =>
      translator.update({ sessionUpdate: 'tool_call', toolCallId, title, kind, rawInput })
    call('a', 'Viewing /w/x.ts', 'read', { path: '/w/x.ts' })
    call('b', 'Finding files matching **/*', 'read', { pattern: '**/*', paths: '/w' })
    call('c', "Searching for 'foo'", 'other', { pattern: 'foo', paths: '/w' })
    call('d', 'batonstand-PublishArtifact', 'other', { title: 'T' })
    call('e', 'my-server-get-thing', 'other', {})
    call('f', 'Track plan', 'other', { query: 'INSERT' })
    const used = out.map((m) => blocks(m)[0])
    expect(used.map((b) => b.name)).toEqual([
      'Read',
      'Glob',
      'Grep',
      'mcp__batonstand__PublishArtifact',
      'mcp__my-server__get-thing',
      'Track plan',
    ])
    expect(used[0].input).toEqual({ file_path: '/w/x.ts' })
  })

  it('shows an edit from the diff its permission request carries', () => {
    const { translator, out } = run()
    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'e1',
      title: 'apply_patch',
      kind: 'edit',
      rawInput: '*** Begin Patch',
    })
    expect(out).toHaveLength(0)
    const info = translator.permission({
      toolCallId: 'e1',
      kind: 'edit',
      title: 'Update file',
      rawInput: {
        fileName: '/w/b.txt',
        diff: 'diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n',
      },
    })
    expect(info).toMatchObject({ name: 'Edit', isEdit: true, paths: ['/w/b.txt'] })
    expect(blocks(out[0])[0]).toMatchObject({
      name: 'Edit',
      input: {
        file_path: '/w/b.txt',
        old_string: 'one\ntwo\nthree',
        new_string: 'one\nTWO\nthree',
      },
    })
  })

  it('shows an edit nobody asked about from its finished diff, a new file as a write', () => {
    const { translator, out } = run()
    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'e1',
      title: 'apply_patch',
      kind: 'edit',
      rawInput: 'x',
    })
    translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'e1',
      status: 'completed',
      content: [{ type: 'diff', path: '/w/new.txt', oldText: '', newText: 'hello' }],
    })
    expect(blocks(out[0])[0]).toMatchObject({
      name: 'Write',
      input: { file_path: '/w/new.txt', content: 'hello' },
    })
  })

  it('marks a refused tool as the user stopping it, and a failed shell command as an error', () => {
    const { translator, out } = run()
    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'a',
      title: 'rm x',
      kind: 'execute',
      rawInput: { command: 'rm x' },
    })
    translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'a',
      status: 'failed',
      rawOutput: { message: 'The user rejected this tool call.', code: 'rejected' },
    })
    translator.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'b',
      title: 'false',
      kind: 'execute',
      rawInput: { command: 'false' },
    })
    translator.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'b',
      status: 'completed',
      rawOutput: {
        content: 'boom\n<shellId: 1 completed with exit code 2>',
        contents: [{ type: 'shell_exit', exitCode: 2 }],
      },
    })
    const results = out.filter((m) => m.type === 'user').map((m) => blocks(m)[0])
    expect(results[0].content.startsWith(REJECTED_TOOL)).toBe(true)
    expect(results[1]).toMatchObject({ content: 'boom', is_error: true })
  })

  it('ends a stopped turn with the note the transcript reads and a failed result', () => {
    const { translator, out } = run()
    translator.finish({ stopReason: 'cancelled', durationMs: 5 })
    expect(blocks(out[0])[0].text).toBe('[Request interrupted by user]')
    expect(out[1]).toMatchObject({ type: 'result', is_error: true })
  })

  it('reports a failure with its reason', () => {
    const { translator, out } = run()
    translator.finish({ error: 'The agent exited with code 1.', durationMs: 5 })
    expect(out[0]).toMatchObject({ is_error: true, errors: ['The agent exited with code 1.'] })
  })
})

describe('oldAndNew', () => {
  it('reads both sides out of a unified diff', () => {
    expect(oldAndNew('--- a\n+++ b\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n')).toEqual({
      oldText: 'keep\nold',
      newText: 'keep\nnew',
    })
  })
})
