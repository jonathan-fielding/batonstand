import type { HookCallback } from '@anthropic-ai/claude-agent-sdk'

/** Tools that can't change files, so they don't wait. */
const READ_ONLY_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'ToolSearch',
  'LSP',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'WebFetch',
  'WebSearch',
  'CronList',
  'EnterPlanMode',
])

/**
 * Holds every other tool until the turn's start checkpoint is saved, so a rewind always has
 * the files as they were before the turn's first change. `ready` is the current turn's wait.
 */
export function checkpointGate(ready: () => Promise<unknown> | undefined): HookCallback {
  return async (input) => {
    if (input.hook_event_name === 'PreToolUse' && !READ_ONLY_TOOLS.has(input.tool_name)) {
      // A checkpoint that failed doesn't stop the turn.
      await ready()?.catch(() => {})
    }
    return {}
  }
}
