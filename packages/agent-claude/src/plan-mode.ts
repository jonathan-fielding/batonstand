import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk'
import { EDIT_TOOLS } from '@batonstand/protocol'

/** Where Claude Code keeps the plans it writes in plan mode. */
export function plansDirectory(env: Record<string, string | undefined> = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'plans')
}

/**
 * Whether `path` is in one of the folders Claude Code keeps its memory in, one per project:
 * `projects/<project>/memory/` under its config folder. Nothing else there is.
 */
export function isMemoryFile(
  path: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const projects = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects')
  if (!isInside(projects, path)) return false
  const [project, folder, ...rest] = relative(projects, path).split(sep)
  return Boolean(project) && folder === 'memory' && rest.length > 0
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
  'rg',
  'stat',
  'echo',
  'true',
  'which',
  'sort',
  'uniq',
  'cut',
  'tr',
  'jq',
  'tree',
  'file',
  'du',
  'df',
  'diff',
  'date',
  'basename',
  'dirname',
  'realpath',
  'cd',
])
const READ_ONLY_GIT = new Set([
  'status',
  'log',
  'diff',
  'show',
  'ls-files',
  'blame',
  'rev-parse',
  'ls-tree',
  'merge-base',
  'describe',
  'cat-file',
  'shortlog',
  'show-ref',
])
/** `gh` subcommands that only read: `gh pr view`, `gh issue list`. */
const READ_ONLY_GH: Record<string, ReadonlySet<string>> = {
  pr: new Set(['view', 'list', 'diff', 'status', 'checks']),
  issue: new Set(['view', 'list', 'status']),
  run: new Set(['view', 'list']),
  repo: new Set(['view']),
  release: new Set(['view', 'list']),
}
const READ_ONLY_PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const READ_ONLY_PACKAGE_COMMANDS = new Set(['ls', 'list', 'why', 'view'])

/** Redirections that write nowhere: `2>/dev/null`, `>/dev/null`, `2>&1`. */
const HARMLESS_REDIRECT = /(?<=\s)(?:2>&1|[12&]?>\s*\/dev\/null)(?=\s|;|\||&|$)/g

/**
 * Splits a command at `&&`, `||`, `;` and `|` outside quotes. Gives `undefined` when anything
 * else could run code or write: redirection, background jobs, brackets, backticks or `$(` outside
 * single quotes, or an unclosed quote. Inside quotes, brackets and operators are plain text.
 */
function splitCommand(command: string): string[] | undefined {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] as string
    if (quote === "'") {
      if (ch === "'") quote = undefined
      current += ch
      continue
    }
    if (ch === '\\') {
      if (i + 1 >= command.length) return undefined
      current += ch + command[++i]
      continue
    }
    if (quote === '"') {
      if (ch === '`' || (ch === '$' && command[i + 1] === '(')) return undefined
      if (ch === '"') quote = undefined
      current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (/[<>`()\n\r]/.test(ch)) {
      return undefined
    } else if (ch === ';' || ch === '|') {
      if (ch === '|' && command[i + 1] === '|') i++
      parts.push(current)
      current = ''
    } else if (ch === '&') {
      if (command[i + 1] !== '&') return undefined
      i++
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (quote) return undefined
  parts.push(current)
  return parts
}

function onlyReads(part: string): boolean {
  const [name, ...args] = part.trim().split(/\s+/)
  const plain = (arg: string | undefined) => (arg ?? '').replace(/["'\\]/g, '')
  if (name === 'git') {
    const writes = (arg: string) => /^(--output|--ext-diff)/.test(plain(arg))
    return READ_ONLY_GIT.has(plain(args[0])) && !args.some(writes)
  }
  if (name === 'gh') return READ_ONLY_GH[plain(args[0])]?.has(plain(args[1])) === true
  if (name && READ_ONLY_PACKAGE_MANAGERS.has(name)) {
    return READ_ONLY_PACKAGE_COMMANDS.has(plain(args[0]))
  }
  if (name === 'find') {
    return !args.some((arg) => /^-(exec|execdir|ok|okdir|delete|fprint\w*|fls)$/.test(plain(arg)))
  }
  if (name === 'sed')
    return args.length > 0 && args[0] === '-n' && !args.some((a) => /^-\w*i/.test(a))
  return READ_ONLY_COMMANDS.has(name ?? '')
}

/** A Claude Code allow rule such as `Bash(npm test)` or `Bash(git fetch:*)`, as a matcher. */
function ruleMatcher(rule: string): RegExp | undefined {
  const inner = /^Bash\((.+)\)$/.exec(rule.trim())?.[1]
  if (!inner || /^[\s:*]*$/.test(inner)) return undefined
  const trailing = /(?::\*| \*)$/.test(inner)
  const body = trailing ? inner.replace(/(?::\*| \*)$/, '') : inner
  const source = body
    .split('*')
    .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${source}${trailing ? '(?:\\s.*)?' : ''}$`)
}

/**
 * Whether a shell command clearly only reads: commands from a short list, joined by `&&`,
 * `||`, `;` or `|`, with no other redirection, no brackets outside quotes (substitution, and
 * zsh's glob qualifiers, can run code) and no background jobs. A part may also match one of
 * `allowRules`, the user's own `Bash(...)` allow rules. It errs towards "no", which only means
 * the user is asked.
 */
export function isReadOnlyCommand(command: string, allowRules: readonly string[] = []): boolean {
  const parts = splitCommand(command.replace(HARMLESS_REDIRECT, ''))
  if (!parts) return false
  const allowed = allowRules.map(ruleMatcher).filter((m): m is RegExp => m !== undefined)
  return parts.every((part) => onlyReads(part) || allowed.some((m) => m.test(part.trim())))
}

/** The `Bash(...)` allow rules in the user's, project's and local Claude Code settings. */
export function bashAllowRules(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const files = [
    join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'settings.json'),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json'),
  ]
  const rules: string[] = []
  for (const file of files) {
    try {
      const allow = JSON.parse(readFileSync(file, 'utf8'))?.permissions?.allow
      if (Array.isArray(allow)) {
        rules.push(...allow.filter((r): r is string => typeof r === 'string'))
      }
    } catch {
      // No such file, or not JSON: no rules from it.
    }
  }
  return rules
}

/**
 * Enforces plan mode. Claude Code alone doesn't: a session that may leave plan mode into
 * bypassing permissions runs commands in plan mode without asking. So in plan mode this asks
 * the user (through `canUseTool`) before anything that could change something; only Claude
 * Code's own plan files are written freely. `onPlanMode` hears that the harness is planning,
 * also when the agent entered plan mode itself. Where `asksBeforeWeb` says so, fetching a web
 * page is asked about too: the address could carry what was read to someone else.
 * `sessionRules` are the allow rules the user granted "for this session".
 */
export function planModeGate(
  env: Record<string, string | undefined> | undefined,
  onPlanMode: () => void,
  asksBeforeWeb: () => boolean = () => false,
  sessionRules: () => readonly string[] = () => [],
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
    if (tool === 'Bash' && typeof args.command === 'string') {
      if (
        isReadOnlyCommand(args.command, [
          ...bashAllowRules(input.cwd, env ?? process.env),
          ...sessionRules(),
        ])
      ) {
        return {}
      }
    }
    const target = args.file_path ?? args.notebook_path
    if ((EDIT_TOOLS as readonly string[]).includes(tool) && typeof target === 'string') {
      if (isInside(plansDirectory(env), resolve(input.cwd, target))) return {}
    }
    return ask('Plan mode: this could change something.')
  }
}
