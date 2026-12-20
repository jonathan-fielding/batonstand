import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { editSandbox } from './claude-runner.ts'
import { isMemoryFile, isReadOnlyCommand, planModeGate, plansDirectory } from './plan-mode.ts'

const env = { HOME: '/home/me' }

const call = (tool_name: string, tool_input: unknown, permission_mode = 'plan') =>
  ({
    hook_event_name: 'PreToolUse',
    tool_name,
    tool_input,
    permission_mode,
    cwd: '/workspace',
  }) as unknown as HookInput

async function decision(input: HookInput, entered: string[] = [], web = false) {
  const gate = planModeGate(
    env,
    () => entered.push('plan'),
    () => web,
  )
  const output = (await gate(input, 'id', {
    signal: new AbortController().signal,
  })) as { hookSpecificOutput?: { permissionDecision?: string } }
  return output.hookSpecificOutput?.permissionDecision ?? 'pass'
}

describe('plan mode', () => {
  it('finds Claude Code’s plan folder', () => {
    expect(plansDirectory(env)).toBe('/home/me/.claude/plans')
    expect(plansDirectory({ CLAUDE_CONFIG_DIR: '/cfg' })).toBe('/cfg/plans')
  })

  it('knows Claude Code’s memory files, under any config folder', () => {
    expect(isMemoryFile('/home/me/.claude/projects/-repo/memory/MEMORY.md', env)).toBe(true)
    expect(isMemoryFile('/cfg/projects/-repo/memory/a.md', { CLAUDE_CONFIG_DIR: '/cfg' })).toBe(
      true,
    )
    expect(isMemoryFile('/home/me/.claude/projects/-repo/memory', env)).toBe(false)
    expect(isMemoryFile('/home/me/.claude/projects/memory/a.md', env)).toBe(false)
    expect(isMemoryFile('/home/me/.claude/plans/a.md', env)).toBe(false)
    expect(isMemoryFile('/elsewhere/projects/-repo/memory/a.md', env)).toBe(false)
  })

  it('knows a command that only reads', () => {
    for (const command of [
      'ls -la',
      'cat a.txt | head -5',
      'git status && git log --oneline -3',
      'grep -rn "todo" src; wc -l README.md',
      // What Claude actually ran to look around, in a real plan-mode run.
      'ls -la && git status --short && git log --oneline -3 && ls hello.txt 2>/dev/null; echo "exit=$?"',
      'which node >/dev/null 2>&1 || echo missing',
      'rg -n "foo(bar|baz)" src | sort | uniq -c',
      "grep -E 'a;b|c&&d' README.md",
      'find . -name "*.ts" -not -path "./node_modules/*"',
      'cd packages && git merge-base HEAD origin/main',
      'gh pr view 12 --json title && gh issue list',
      'pnpm why left-pad',
      'sed -n 1,5p a.txt',
    ]) {
      expect(isReadOnlyCommand(command), command).toBe(true)
    }
    for (const command of [
      'touch sneaky.txt',
      'ls > files.txt',
      'cat a && rm a',
      'echo $(rm -rf build)',
      'ls & rm a',
      'git commit -m x',
      'git diff --output=patch',
      'find . -delete',
      'ls\nrm a',
      'ls 2>/dev/nullx',
      'ls > /dev/null > files.txt',
      "ls *(e:'rm a':)",
      'git diff "--output=patch"',
      'echo hi >> notes.txt',
      'echo "$(rm a)"',
      'echo "`rm a`"',
      'echo "unclosed',
      'find . -exec rm {} +',
      'gh pr merge 12',
      'gh pr view 1; gh api -X DELETE /x',
      'npm install left-pad',
      'sed -i s/a/b/ a.txt',
      'sed -n 1p a -i',
      'git branch -D x',
      'echo "a" > out.txt',
    ]) {
      expect(isReadOnlyCommand(command), command).toBe(false)
    }
  })

  it('also lets through what the user’s own allow rules cover', () => {
    const rules = ['Bash(npm test)', 'Bash(git fetch:*)', 'Bash(pnpm run *)', 'Bash(*)', 'Edit']
    expect(isReadOnlyCommand('npm test 2>&1', rules)).toBe(true)
    expect(isReadOnlyCommand('git fetch origin && git log -1', rules)).toBe(true)
    expect(isReadOnlyCommand('pnpm run lint', rules)).toBe(true)
    expect(isReadOnlyCommand('npm test && rm a', rules)).toBe(false)
    expect(isReadOnlyCommand('npm test:e2e', rules)).toBe(false)
    expect(isReadOnlyCommand('git fetcher', rules)).toBe(false)
    expect(isReadOnlyCommand('npm test > out.txt', rules)).toBe(false)
    expect(isReadOnlyCommand('rm a', rules)).toBe(false)
  })

  it('asks before anything that could change something, only in plan mode', async () => {
    const entered: string[] = []
    expect(await decision(call('Bash', { command: 'touch x' }), entered)).toBe('ask')
    expect(await decision(call('Write', { file_path: '/workspace/a.ts' }))).toBe('ask')
    expect(await decision(call('mcp__github__create_issue', {}))).toBe('ask')
    expect(await decision(call('Bash', { command: 'git status' }))).toBe('pass')
    expect(await decision(call('Read', { file_path: '/workspace/a.ts' }))).toBe('pass')
    expect(await decision(call('ExitPlanMode', {}))).toBe('pass')
    expect(await decision(call('Write', { file_path: '/home/me/.claude/plans/idea.md' }))).toBe(
      'pass',
    )
    expect(entered).toEqual(['plan'])
    expect(await decision(call('Bash', { command: 'touch x' }, 'bypassPermissions'))).toBe('pass')
  })

  it('stops asking about a command the user allowed for the session', async () => {
    const rules: string[] = []
    const gate = planModeGate(
      env,
      () => {},
      undefined,
      () => rules,
    )
    const run = async () => {
      const output = (await gate(call('Bash', { command: 'make check 2>&1' }), 'id', {
        signal: new AbortController().signal,
      })) as { hookSpecificOutput?: { permissionDecision?: string } }
      return output.hookSpecificOutput?.permissionDecision ?? 'pass'
    }
    expect(await run()).toBe('ask')
    rules.push('Bash(make check)')
    expect(await run()).toBe('pass')
  })

  it('asks before a web page is fetched, where it’s to, and only while planning', async () => {
    const fetching = (mode?: string) => call('WebFetch', { url: 'https://example.com' }, mode)
    expect(await decision(fetching())).toBe('pass')
    expect(await decision(fetching(), [], true)).toBe('ask')
    expect(await decision(fetching('bypassPermissions'), [], true)).toBe('pass')
    expect(await decision(call('WebSearch', { query: 'x' }), [], true)).toBe('pass')
  })

  it('lets plan files through the workspace sandbox, and nothing else outside it', async () => {
    const sandbox = editSandbox(['/workspace', plansDirectory(env)])
    const run = (file_path: string) =>
      sandbox(call('Write', { file_path }), 'id', { signal: new AbortController().signal })
    expect(await run('/home/me/.claude/plans/idea.md')).toEqual({})
    expect(await run('/home/me/.claude/settings.json')).toHaveProperty('hookSpecificOutput')
  })
})
