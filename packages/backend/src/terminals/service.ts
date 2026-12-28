import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  MAX_TERMINALS,
  ProtocolError,
  RUN_SCRIPT_ACTION,
  runnable,
  TERMINAL_SCROLLBACK_SETTING,
  type TerminalOutput,
  type TerminalSize,
  type TerminalTab,
} from '@batonstand/protocol'
import { SerializeAddon } from '@xterm/addon-serialize'
import headless from '@xterm/headless'
import pty from 'node-pty'
import type { Database } from '../db/index.ts'
import { PORTS_EACH } from '../db/writes.ts'
import { environmentFor } from '../environment.ts'
import type { GitHubProcessEnv } from '../github/process-env.ts'
import { workspaceEnv } from '../workspaces/setup.ts'
import { loginShellEnv } from '../workspaces/shell-env.ts'
import { listeningPorts } from './ports.ts'
import { parseShellMark, programName, writeZshIntegration } from './shell-integration.ts'

/** Which terminal GetTerminalOutput reads. */
export type TerminalSource = 'auto' | 'run_script' | 'terminal' | 'spotlight'

/** Colour codes and other escape sequences: CSI, OSC and charset selection. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are what's removed
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(\u0007|\u001b\\)|\u001b[()][A-Z0-9]/g
const stripAnsi = (text: string) => text.replace(ANSI, '')

/** Output is sent in batches, at most this often. */
const BATCH_MS = 8
/** The history is saved this long after output, so a crash loses little. */
const SAVE_MS = 2000
/** The shell is paused while more than this much output waits to be read. */
const HIGH_WATER = 4 * 1024 * 1024
const LOW_WATER = 512 * 1024
/** A stopped action has this long to end before it's killed. */
const KILL_AFTER_MS = 5000
/** The same while the app is closing, which can't wait as long. */
const CLOSING_KILL_AFTER_MS = 1500

const note = (text: string) => `\x1b[0m\r\n\x1b[2m[${text}]\x1b[0m\r\n`
export const RESTORED_NOTE = 'Restored. The earlier shell ended when Batonstand closed.'

/** Signals a process group; false once nothing is left in it. */
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

async function groupEnds(pid: number, withinMs: number): Promise<boolean> {
  for (const end = Date.now() + withinMs; signalGroup(pid, 0); await sleep(25)) {
    if (Date.now() >= end) return false
  }
  return true
}

type TerminalRow = NonNullable<ReturnType<Database['reads']['getTerminal']>>

interface Live {
  row: TerminalRow
  screen: InstanceType<typeof headless.Terminal>
  serializer: SerializeAddon
  size: TerminalSize
  shell?: pty.IPty
  starting?: Promise<void>
  listeners: Set<(data: string) => void>
  batch: string
  flushTimer?: ReturnType<typeof setTimeout>
  saveTimer?: ReturnType<typeof setTimeout>
  unread: number
  command?: string
  lastExit?: number
  /** Set while an action is being stopped: its shell and everything it started. */
  stopping?: Promise<void>
  closed: boolean
}

export interface TerminalServiceOptions {
  db: Database
  /** Where histories and the shell integration files go. */
  dataDir: string
  /** The environment shells start from (their own startup files add to it). */
  env?: Record<string, string>
  /** The environment actions run in; defaults to the login shell's, as for setup scripts. */
  actionEnv?: () => Promise<Record<string, string>>
  /** How long a stopped action has to end before it's killed. */
  killAfterMs?: number
  /** Gives shells and actions the GitHub token and the bundled `gh`. */
  githubEnv?: GitHubProcessEnv
}

/** What a terminal's process sees: the base environment, the workspace's variables, a screen. */
function terminalEnv(
  base: Record<string, string>,
  variables: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {
    ...base,
    ...variables,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Batonstand',
    LANG: base.LANG || 'en_US.UTF-8',
  }
  // A new shell sets these itself; Electron's own are the app's business.
  for (const name of Object.keys(result)) {
    if (['PWD', 'OLDPWD', 'SHLVL', '_'].includes(name) || name.startsWith('ELECTRON_')) {
      delete result[name]
    }
  }
  return result
}

/**
 * Terminals: a shell per tab, running in the backend so a window reload keeps it.
 * A copy of each screen is kept to replay to a window, and saved so the history outlives the
 * app; the shell itself doesn't, and a new one starts when the tab is next opened.
 *
 * The repository's run script and actions run in terminals of their own, which
 * only run when asked to.
 */
export function createTerminalService({
  db,
  dataDir,
  env = process.env as Record<string, string>,
  actionEnv = loginShellEnv,
  killAfterMs = KILL_AFTER_MS,
  githubEnv,
}: TerminalServiceOptions) {
  const historyDir = join(dataDir, 'terminals')
  mkdirSync(historyDir, { recursive: true })
  const integration = writeZshIntegration(dataDir)
  const live = new Map<string, Live>()
  const watchers = new Map<string, Set<(terminals: TerminalTab[]) => void>>()
  /** The last start asked for in each repository; starts take turns. */
  const starts = new Map<string, Promise<unknown>>()
  let closing = false

  const historyPath = (id: string) => join(historyDir, `${id}.history`)

  function toTab(row: TerminalRow): TerminalTab {
    const terminal = live.get(row.id)
    const program = terminal?.command ? programName(terminal.command) : undefined
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      number: row.number,
      running: terminal?.shell !== undefined,
      ...(terminal?.command !== undefined && { command: terminal.command }),
      ...(program && { program }),
      ...(terminal?.lastExit !== undefined && !row.actionId && { lastExit: terminal.lastExit }),
      ...(row.actionId && {
        action: {
          id: row.actionId,
          state: terminal?.stopping ? 'stopping' : terminal?.shell ? 'running' : 'stopped',
          ...(terminal?.lastExit !== undefined && { exitCode: terminal.lastExit }),
        },
      }),
    }
  }

  const list = (workspaceId: string) => db.reads.listTerminals(workspaceId).map(toTab)

  function changed(workspaceId: string) {
    const listeners = watchers.get(workspaceId)
    if (!listeners?.size) return
    const terminals = list(workspaceId)
    for (const listener of listeners) listener(terminals)
  }

  function save(terminal: Live) {
    clearTimeout(terminal.saveTimer)
    terminal.saveTimer = undefined
    if (terminal.closed) return
    const history = terminal.serializer.serialize({ excludeAltBuffer: true, excludeModes: true })
    const path = historyPath(terminal.row.id)
    try {
      writeFileSync(`${path}.tmp`, history)
      renameSync(`${path}.tmp`, path)
    } catch (error) {
      console.error(`[terminals] couldn’t save the history of ${terminal.row.id}:`, error)
    }
  }

  /** Puts output on the saved screen and sends it to the windows watching. */
  function show(terminal: Live, data: string) {
    terminal.unread += data.length
    terminal.screen.write(data, () => {
      terminal.unread -= data.length
      if (terminal.unread < LOW_WATER) terminal.shell?.resume()
    })
    if (terminal.unread > HIGH_WATER) terminal.shell?.pause()
    for (const listener of terminal.listeners) listener(data)
    terminal.saveTimer ??= setTimeout(() => save(terminal), SAVE_MS)
  }

  function flush(terminal: Live) {
    clearTimeout(terminal.flushTimer)
    terminal.flushTimer = undefined
    const data = terminal.batch
    terminal.batch = ''
    if (data && !terminal.closed) show(terminal, data)
  }

  function startShell(terminal: Live) {
    const workspace = db.reads.getWorkspace(terminal.row.workspaceId)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (workspace?.state === 'archived') {
      show(terminal, note('The workspace is archived.'))
      return
    }
    if (!workspace || !repo || !existsSync(workspace.directoryPath)) {
      show(terminal, note('The workspace folder is missing, so no shell could start.'))
      return
    }
    const shell = env.SHELL || '/bin/zsh'
    const nonce = randomUUID()
    const base = githubEnv ? githubEnv.forProcessNow(env) : env
    const shellEnv = terminalEnv(base, {
      ...environmentFor(db, repo.id),
      ...workspaceEnv(repo, workspace),
    })
    if (basename(shell) === 'zsh') {
      if (env.ZDOTDIR !== undefined) shellEnv.BATONSTAND_USER_ZDOTDIR = env.ZDOTDIR
      shellEnv.ZDOTDIR = integration
      shellEnv.BATONSTAND_SHELL_NONCE = nonce
    }
    let child: pty.IPty
    try {
      child = pty.spawn(shell, ['-l'], {
        name: 'xterm-256color',
        cwd: workspace.directoryPath,
        env: shellEnv,
        ...terminal.size,
      })
    } catch (error) {
      show(terminal, note(`The shell ${shell} couldn’t start: ${(error as Error).message}`))
      return
    }
    terminal.shell = child
    terminal.lastExit = undefined
    // One handler per shell: marks from an earlier one no longer count.
    const marks = terminal.screen.parser.registerOscHandler(633, (data) => {
      const mark = parseShellMark(data, nonce)
      if (!mark) return false
      if (mark.kind === 'start') terminal.command = mark.command
      else {
        terminal.command = undefined
        terminal.lastExit = mark.exitCode
      }
      changed(terminal.row.workspaceId)
      return true
    })
    child.onData((data) => {
      if (terminal.shell !== child) return
      terminal.batch += data
      terminal.flushTimer ??= setTimeout(() => flush(terminal), BATCH_MS)
      if (terminal.batch.length > HIGH_WATER) flush(terminal)
    })
    child.onExit(({ exitCode }) => {
      if (terminal.shell !== child || terminal.closed) return
      flush(terminal)
      terminal.shell = undefined
      terminal.command = undefined
      show(
        terminal,
        note(`The shell exited with code ${exitCode}. Press Return to start a new one.`),
      )
      // After the screen has read what's left, which may hold marks.
      terminal.screen.write('', () => {
        marks.dispose()
        changed(terminal.row.workspaceId)
      })
    })
    changed(terminal.row.workspaceId)
  }

  /** Runs an action's command in its terminal, in a process group of its own. */
  function startAction(
    terminal: Live,
    command: string,
    cwd: string,
    variables: Record<string, string>,
  ) {
    // A clean screen for each run.
    show(terminal, '\x1bc')
    terminal.lastExit = undefined
    let child: pty.IPty
    try {
      child = pty.spawn('/bin/zsh', ['-c', command], {
        name: 'xterm-256color',
        cwd,
        env: variables,
        ...terminal.size,
      })
    } catch (error) {
      show(terminal, note(`It couldn’t start: ${(error as Error).message}`))
      return
    }
    terminal.shell = child
    child.onData((data) => {
      if (terminal.shell !== child) return
      terminal.batch += data
      terminal.flushTimer ??= setTimeout(() => flush(terminal), BATCH_MS)
      if (terminal.batch.length > HIGH_WATER) flush(terminal)
    })
    child.onExit(({ exitCode, signal }) => {
      if (terminal.shell !== child || terminal.closed) return
      flush(terminal)
      terminal.shell = undefined
      if (terminal.stopping) show(terminal, note('Stopped.'))
      else if (signal) show(terminal, note(`Ended by signal ${signal}.`))
      else {
        terminal.lastExit = exitCode
        show(terminal, note(`Exited with code ${exitCode}.`))
      }
      changed(terminal.row.workspaceId)
    })
    changed(terminal.row.workspaceId)
  }

  /** Stops an action and everything it started, killing what doesn't end in time. */
  function stopAction(terminal: Live, within = killAfterMs): Promise<void> {
    const child = terminal.shell
    if (terminal.stopping || !terminal.row.actionId || !child) {
      return terminal.stopping ?? Promise.resolve()
    }
    const stopping = (async () => {
      signalGroup(child.pid, 'SIGTERM')
      if (!(await groupEnds(child.pid, within))) {
        signalGroup(child.pid, 'SIGKILL')
        await groupEnds(child.pid, 1000)
      }
      // Its exit is reported a moment after the processes are gone.
      for (let i = 0; i < 100 && terminal.shell === child; i++) await sleep(10)
      // Its exit still hasn't come: what it would have said is said now, and it's ignored.
      if (terminal.shell === child) {
        flush(terminal)
        terminal.shell = undefined
        if (!terminal.closed) show(terminal, note('Stopped.'))
      }
    })().finally(() => {
      terminal.stopping = undefined
      if (!terminal.closed) changed(terminal.row.workspaceId)
    })
    terminal.stopping = stopping
    changed(terminal.row.workspaceId)
    return stopping
  }

  /** What the repository offers to run: Spotlight testing takes the run script's place. */
  const offered = (repo: Parameters<typeof runnable>[0] & { spotlightTesting: boolean }) =>
    runnable(repo).filter(({ id }) => !(repo.spotlightTesting && id === RUN_SCRIPT_ACTION))

  /** The workspace and command an action would run, checked. */
  function resolveAction(workspaceId: string, actionId: string) {
    const workspace = db.reads.getWorkspace(workspaceId)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (!workspace || !repo) {
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    }
    if (
      workspace.state === 'initializing' ||
      workspace.state === 'archived' ||
      !existsSync(workspace.directoryPath)
    ) {
      throw new ProtocolError('invalid_input', 'The workspace folder isn’t ready yet.')
    }
    const action = offered(repo).find((candidate) => candidate.id === actionId)
    if (!action) {
      throw new ProtocolError('not_found', 'The repository no longer has that action.')
    }
    return { workspace, repo, action }
  }

  async function startRun(workspaceId: string, actionId: string, size: TerminalSize) {
    const { repo } = resolveAction(workspaceId, actionId)
    if (repo.runMode === 'nonconcurrent') {
      const others = [...live.values()].filter(
        ({ row }) =>
          row.actionId === actionId &&
          row.workspaceId !== workspaceId &&
          db.reads.getWorkspace(row.workspaceId)?.repoId === repo.id,
      )
      await Promise.all(others.map((other) => stopAction(other)))
    }
    const row = await db.write('actionTerminal', { workspaceId, actionId })
    const terminal = open(row.id, size)
    resize(terminal, size)
    await stopAction(terminal)
    const base = githubEnv ? await githubEnv.forProcess(await actionEnv()) : await actionEnv()
    // Read again: the settings may have changed while the others were stopping.
    const { workspace, repo: latest, action } = resolveAction(workspaceId, actionId)
    if (closing || terminal.closed) {
      throw new ProtocolError('invalid_input', 'It was closed before it could start.')
    }
    startAction(
      terminal,
      action.command,
      workspace.directoryPath,
      terminalEnv(base, { ...environmentFor(db, latest.id), ...workspaceEnv(latest, workspace) }),
    )
    return toTab(row)
  }

  /** The terminal in memory, restoring its history and starting its shell the first time. */
  function open(id: string, size: TerminalSize): Live {
    const found = live.get(id)
    if (found) return found
    const row = db.reads.getTerminal(id)
    if (!row) throw new ProtocolError('not_found', 'That terminal no longer exists.')
    const screen = new headless.Terminal({
      ...size,
      scrollback: db.reads.getSetting(TERMINAL_SCROLLBACK_SETTING),
      allowProposedApi: true,
    })
    const serializer = new SerializeAddon()
    screen.loadAddon(serializer)
    const terminal: Live = {
      row,
      screen,
      serializer,
      size,
      listeners: new Set(),
      batch: '',
      unread: 0,
      closed: false,
    }
    live.set(id, terminal)
    let history = ''
    try {
      history = readFileSync(historyPath(id), 'utf8')
    } catch {
      // A new terminal.
    }
    // An action's history is its last run's output; it runs again only when asked to.
    if (history) screen.write(row.actionId ? history : history + note(RESTORED_NOTE))
    if (!row.actionId) startShell(terminal)
    return terminal
  }

  function resize(terminal: Live, { cols, rows }: TerminalSize) {
    if (cols === terminal.size.cols && rows === terminal.size.rows) return
    terminal.size = { cols, rows }
    terminal.screen.resize(cols, rows)
    terminal.shell?.resize(cols, rows)
  }

  function dispose(terminal: Live) {
    terminal.closed = true
    clearTimeout(terminal.flushTimer)
    clearTimeout(terminal.saveTimer)
    const shell = terminal.shell
    terminal.shell = undefined
    if (shell && terminal.row.actionId) signalGroup(shell.pid, 'SIGKILL')
    else shell?.kill('SIGHUP')
    terminal.listeners.clear()
    terminal.screen.dispose()
    live.delete(terminal.row.id)
  }

  /** Ends what runs in a terminal and puts it away, its history saved. */
  async function shutDown(terminal: Live, killAfter: number) {
    await stopAction(terminal, killAfter)
    flush(terminal)
    // The screen reads output a little later: wait, so the history has it all.
    await new Promise<void>((resolve) => terminal.screen.write('', resolve))
    save(terminal)
    dispose(terminal)
  }

  async function close(id: string) {
    const row = db.reads.getTerminal(id)
    if (!row) return
    const terminal = live.get(id)
    if (terminal) {
      await stopAction(terminal)
      dispose(terminal)
    }
    await db.write('deleteTerminal', { id })
    rmSync(historyPath(id), { force: true })
    changed(row.workspaceId)
  }

  return {
    list,

    /** The workspace's terminals now, and again whenever they change. */
    /**
     * What a workspace's terminal shows, as text, for its agent (GetTerminalOutput): the run
     * script's or an action's (`run_script`), a shell's (`terminal`), or with `auto` whichever
     * is running, the run script first. The last `maxLines` lines of its scrollback.
     */
    output(
      workspaceId: string,
      { source = 'auto', maxLines = 1000 }: { source?: TerminalSource; maxLines?: number } = {},
    ): { terminal: string; text: string } | undefined {
      const rows = db.reads.listTerminals(workspaceId)
      const actions = rows.filter((row) => row.actionId)
      const shells = rows.filter((row) => !row.actionId)
      const running = (row: TerminalRow) => live.get(row.id)?.shell !== undefined
      const candidates =
        source === 'run_script'
          ? actions
          : source === 'terminal'
            ? shells
            : [...actions.filter(running), ...shells.filter(running), ...actions, ...shells]
      const row = candidates.find((r) => live.has(r.id)) ?? candidates[0]
      if (!row) return undefined
      const terminal = live.get(row.id)
      let lines: string[]
      if (terminal) {
        const buffer = terminal.screen.buffer.normal
        lines = []
        for (let i = 0; i < buffer.length; i++) {
          lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        }
      } else {
        let history = ''
        try {
          history = readFileSync(historyPath(row.id), 'utf8')
        } catch {
          // Never had output.
        }
        lines = stripAnsi(history).split(/\r?\n/)
      }
      lines = lines.map((line) => line.trimEnd())
      while (lines.length > 0 && lines.at(-1) === '') lines.pop()
      const label = row.actionId ? `the run script (${row.actionId})` : `terminal ${row.number}`
      return { terminal: label, text: lines.slice(-maxLines).join('\n') }
    },

    watch(workspaceId: string, listener: (terminals: TerminalTab[]) => void): () => void {
      const listeners = watchers.get(workspaceId) ?? new Set()
      watchers.set(workspaceId, listeners)
      listeners.add(listener)
      listener(list(workspaceId))
      return () => listeners.delete(listener)
    },

    async create(workspaceId: string, size: TerminalSize): Promise<TerminalTab> {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (
        workspace.state === 'initializing' ||
        workspace.state === 'archived' ||
        !existsSync(workspace.directoryPath)
      ) {
        throw new ProtocolError('invalid_input', 'The workspace folder isn’t ready yet.')
      }
      const row = await db.write('createTerminal', { workspaceId, limit: MAX_TERMINALS })
      if (!row) {
        throw new ProtocolError('invalid_input', `Maximum ${MAX_TERMINALS} terminals allowed.`)
      }
      open(row.id, size)
      changed(workspaceId)
      return toTab(row)
    },

    close,

    /** Runs the repository's run script or action in the workspace, in its own terminal. */
    async start(workspaceId: string, actionId: string, size: TerminalSize): Promise<TerminalTab> {
      const { repo } = resolveAction(workspaceId, actionId)
      const turn = (starts.get(repo.id) ?? Promise.resolve())
        .catch(() => {})
        .then(() => startRun(workspaceId, actionId, size))
      starts.set(repo.id, turn)
      return turn
    },

    async stop(id: string) {
      const terminal = live.get(id)
      if (terminal) await stopAction(terminal)
    },

    /** Closes the terminals of actions the repository no longer offers. */
    async prune(repoId: string) {
      const repo = db.reads.getRepo(repoId)
      if (!repo) return
      const kept = new Set(offered(repo).map((action) => action.id))
      const gone = db.reads
        .listWorkspaces()
        .filter((workspace) => workspace.repoId === repoId)
        .flatMap((workspace) => db.reads.listTerminals(workspace.id))
        .filter((row) => row.actionId && !kept.has(row.actionId))
      await Promise.all(gone.map((row) => close(row.id)))
    },

    write(id: string, data: string) {
      const terminal = live.get(id)
      if (!terminal) throw new ProtocolError('not_found', 'That terminal isn’t open.')
      if (terminal.shell) terminal.shell.write(data)
      else if (data.includes('\r') && !terminal.row.actionId) startShell(terminal)
    },

    resize(id: string, size: TerminalSize) {
      const terminal = live.get(id)
      if (terminal) resize(terminal, size)
    },

    /**
     * Sends everything the terminal shows, then each new piece of output. Opens it (and
     * starts a shell) if it isn't open.
     */
    subscribe(
      id: string,
      size: TerminalSize,
      listener: (output: TerminalOutput) => void,
    ): () => void {
      const terminal = open(id, size)
      resize(terminal, size)
      flush(terminal)
      // Output that follows waits until the screen has been copied.
      let waiting: string[] | undefined = []
      const receive = (data: string) => {
        if (waiting) waiting.push(data)
        else listener({ kind: 'data', data })
      }
      terminal.listeners.add(receive)
      terminal.screen.write('', () => {
        if (!terminal.listeners.has(receive)) return
        const data = terminal.serializer.serialize()
        listener({ kind: 'snapshot', data, ...terminal.size })
        for (const piece of waiting ?? []) listener({ kind: 'data', data: piece })
        waiting = undefined
      })
      return () => terminal.listeners.delete(receive)
    },

    /**
     * The local ports that what runs in the workspace's terminals listens on: those set aside
     * for the workspace first.
     */
    async ports(workspaceId: string): Promise<number[]> {
      const roots = [...live.values()]
        .filter(({ row }) => row.workspaceId === workspaceId)
        .flatMap(({ shell }) => (shell ? [shell.pid] : []))
      const ports = await listeningPorts(roots)
      const first = db.reads.getWorkspace(workspaceId)?.port
      const own = (port: number) =>
        first !== null && first !== undefined && port >= first && port < first + PORTS_EACH
      return [...ports.filter(own), ...ports.filter((port) => !own(port))]
    },

    /** Stops every action running in the workspace; returns once they have ended. */
    async stopActions(workspaceId: string): Promise<number> {
      const running = list(workspaceId).filter((tab) => tab.action?.state === 'running')
      await Promise.all(
        running.map(async (tab) => {
          const terminal = live.get(tab.id)
          if (terminal) await stopAction(terminal)
        }),
      )
      return running.length
    },

    /** Whether an action is running in the workspace. */
    actionsRunning(workspaceId: string): boolean {
      return list(workspaceId).some((tab) => tab.action && tab.action.state !== 'stopped')
    },

    /** Ends the workspace's shells and actions, keeping its tabs and their histories. */
    async closeWorkspace(workspaceId: string) {
      const open = [...live.values()].filter(({ row }) => row.workspaceId === workspaceId)
      await Promise.all(open.map((terminal) => shutDown(terminal, killAfterMs)))
      changed(workspaceId)
    },

    /** Saves every history and ends the shells (the backend is stopping). */
    async closeAll() {
      closing = true
      await Promise.all(
        [...live.values()].map((terminal) =>
          shutDown(terminal, Math.min(killAfterMs, CLOSING_KILL_AFTER_MS)),
        ),
      )
    },
  }
}

export type TerminalService = ReturnType<typeof createTerminalService>
