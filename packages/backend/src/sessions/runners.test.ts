import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type RecordedTurn, recordedQuery } from '@batonstand/agent-claude'
import { ANTHROPIC_API_KEY_SECRET } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { loginShellEnv } from '../workspaces/shell-env.ts'
import { claudeRunnerFactory } from './runners.ts'
import type { RunnerFactory } from './service.ts'

const turns: RecordedTurn[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../agent-claude/src/fixtures/claude-session.json'),
    'utf8',
  ),
).turns

const rows = {
  session: { id: 'session-1', harnessSessionId: null },
  workspace: {
    id: 'w1',
    name: 'oak',
    branch: 'oak',
    directoryPath: '/work/oak',
    targetBranch: 'main',
  },
  repo: { id: 'r1', name: 'demo', rootPath: '/code/demo', defaultBranch: 'main' },
} as unknown as Parameters<RunnerFactory>[0]

/** Starts one turn through the factory and returns the options Claude Code was given. */
async function optionsFor(apiKey: string | undefined) {
  const replay = recordedQuery(turns)
  const factory = claudeRunnerFactory({
    query: replay.fake,
    secrets: { get: async (key) => (key === ANTHROPIC_API_KEY_SECRET ? apiKey : undefined) },
  })
  let idle: () => void = () => {}
  const done = new Promise<void>((resolve) => (idle = resolve))
  const runner = await factory(rows, {
    onOutput: () => {},
    onStatus: (status) => status === 'idle' && idle(),
  })
  runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
  await done
  runner.close()
  return replay.runs[0]?.options
}

describe('claudeRunnerFactory', () => {
  it('signs Claude Code in with the API key from Settings when there is one', async () => {
    const options = await optionsFor('sk-ant-test-key')
    expect(options?.env?.ANTHROPIC_API_KEY).toBe('sk-ant-test-key')
    expect(options?.cwd).toBe('/work/oak')
  })

  it('otherwise leaves Claude Code to its own login', async () => {
    const options = await optionsFor(undefined)
    // Whatever the user's login shell sets, if anything; nothing from us.
    expect(options?.env?.ANTHROPIC_API_KEY).toBe((await loginShellEnv()).ANTHROPIC_API_KEY)
  })
})
