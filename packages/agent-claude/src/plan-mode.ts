import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk'
import { EDIT_TOOLS } from '@batonstand/protocol'

/** Where Claude Code keeps the plans it writes in plan mode. */
export function plansDirectory(env: Record<string, string | undefined> = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'plans')
}

/** Whether `path` is `dir` or inside it. */
export function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Why a web page is asked about while planning, for the user. */
export const WEB_NOTE =
  'This chat has words from an extension. Check the address: hidden instructions could put what Claude has read into it.'

/**
 * Tools that run in plan mode without asking: they only read, talk to the user, or hand work
 * to a sub-agent (whose own tool calls come through the same gate).
 */
const PLANNING_TOOLS = new Set([
  'Read',
  'NotebookRead',
  'Glob',
  'Grep',
  'LS',
  'ToolSearch',
  'LSP',
  'TaskCreate',
  'TaskUpdate',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'TodoWrite',
  'WebFetch',
  'WebSearch',
  'CronList',
  'Agent',
  'Task',
  'Skill',
  'EnterPlanMode',
  'ExitPlanMode',
  'AskUserQuestion',
])

const READ_ONLY_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'pwd',
  'grep',
  'stat',
  'echo',
  'true',
  'which',
])
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'ls-files', 'blame', 'rev-parse'])

/** Redirections that write nowhere: `2>/dev/null`, `>/dev/null`, `2>&1`. */
const HARMLESS_REDIRECT = /(?<=\s)(?:2>&1|[12&]?>\s*\/dev\/null)(?=\s|;|\||&|$)/g

/**
 * Whether a shell command clearly only reads: commands from a short list, joined by `&&`,
 * `||`, `;` or `|`, with no other redirection, no brackets (substitution, and zsh's glob
 * qualifiers, can run code) and no background jobs. It errs towards "no", which only means
 * the user is asked.
 */
export function isReadOnlyCommand(command: string): boolean {
  const rest = command.replace(HARMLESS_REDIRECT, '')
  if (/[<>`(\n\r]/.test(rest)) return false
  const parts = rest.split(/&&|\|\||;|\|/)
  return parts.every((part) => {
    if (part.includes('&')) return false
    const [name, ...args] = part.trim().split(/\s+/)
    if (name === 'git') {
      const writes = (arg: string) => /^(--output|--ext-diff)/.test(arg.replace(/["'\\]/g, ''))
      return READ_ONLY_GIT.has(args[0] ?? '') && !args.some(writes)
    }
    return READ_ONLY_COMMANDS.has(name ?? '')
  })
}

/**
 * Enforces plan mode. Claude Code alone doesn't: a session that may leave plan mode into
 * bypassing permissions runs commands in plan mode without asking. So in plan mode this asks
 * the user (through `canUseTool`) before anything that could change something; only Claude
 * Code's own plan files are written freely. `onPlanMode` hears that the harness is planning,
 * also when the agent entered plan mode itself. Where `asksBeforeWeb` says so, fetching a web
 * page is asked about too: the address could carry what was read to someone else.
 */
export function planModeGate(
  env: Record<string, string | undefined> | undefined,
  onPlanMode: () => void,
  asksBeforeWeb: () => boolean = () => false,
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || input.permission_mode !== 'plan') return {}
    onPlanMode()
    const tool = input.tool_name
    const ask = (reason: string) => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'ask' as const,
        permissionDecisionReason: reason,
      },
    })
    if (tool === 'WebFetch' && asksBeforeWeb()) return ask(WEB_NOTE)
    if (PLANNING_TOOLS.has(tool)) return {}
    const args = (input.tool_input ?? {}) as Record<string, unknown>
    if (tool === 'Bash' && typeof args.command === 'string' && isReadOnlyCommand(args.command)) {
      return {}
    }
    const target = args.file_path ?? args.notebook_path
    if ((EDIT_TOOLS as readonly string[]).includes(tool) && typeof target === 'string') {
      if (isInside(plansDirectory(env), resolve(input.cwd, target))) return {}
    }
    return ask('Plan mode: this could change something.')
  }
}
