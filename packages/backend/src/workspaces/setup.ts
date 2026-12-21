import { type ChildProcess, spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Database } from '../db/index.ts'
import { environmentFor } from '../environment.ts'
import { checkoutsOf } from './checkouts.ts'
import { type Env, loginShellEnv } from './shell-env.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

export interface SetupOptions {
  db: Database
  /** Logs go in `<logsDir>/workspaces/<workspace id>/setup.log`. */
  logsDir: string
  /** The base environment; defaults to the login shell's. */
  shellEnv?: () => Promise<Env>
}

/** Variables every setup script (and later, agent) sees. */
export function workspaceEnv(repo: RepoRow, workspace: WorkspaceRow): Env {
  return {
    BATONSTAND_WORKSPACE_ID: workspace.id,
    BATONSTAND_WORKSPACE_NAME: workspace.name,
    BATONSTAND_WORKSPACE_PATH: workspace.directoryPath,
    // A project has no checkout of its own to point at.
    ...(repo.kind === 'repository' && { BATONSTAND_ROOT_PATH: repo.rootPath }),
    BATONSTAND_DEFAULT_BRANCH: workspace.targetBranch,
    BATONSTAND_IS_LOCAL: '1',
    // Ten ports of its own, this one and the nine after it.
    ...(workspace.port !== null && { BATONSTAND_PORT: String(workspace.port) }),
  }
}

/** A stopped script has this long to end before it's killed. */
const KILL_AFTER_MS = 5000
/** The same while the app is closing, which can't wait as long. */
const CLOSING_KILL_AFTER_MS = 1500

/** Signals a script's whole process group. */
function signalScript(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}

/** Whether anything is left in a script's process group. */
function groupAlive(child: ChildProcess) {
  if (!child.pid) return false
  try {
    process.kill(-child.pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Runs a repository's script as setup does: non-interactive zsh, stdin closed, output to `log`,
 * in a process group of its own. `done` is its exit code, or why it ended without one.
 */
export function spawnScript(script: string, cwd: string, env: Env, log: NodeJS.WritableStream) {
  log.write(`$ ${script.split('\n').join('\n  ')}\n\n`)
  // Its own process group, so stopping it stops everything the script started.
  const child = spawn('/bin/zsh', ['-c', script], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  const done = new Promise<number | string>((resolve) => {
    child.once('error', (error) => resolve(error.message))
    // Waits for the script itself, not for background processes it left holding the pipes.
    child.once('exit', (exitCode, signal) => {
      const closed = new Promise((ended) => child.once('close', ended))
      void Promise.race([closed, sleep(500)]).then(() => {
        child.stdout.unpipe(log)
        child.stderr.unpipe(log)
        resolve(exitCode ?? signal ?? 'unknown')
      })
    })
  })
  /** Ends it and everything it started, killing what won't end. */
  const stop = () => {
    signalScript(child, 'SIGTERM')
    const timer = setTimeout(() => signalScript(child, 'SIGKILL'), KILL_AFTER_MS)
    void done.finally(() => clearTimeout(timer))
  }
  /** Ends it as `stop` does, sooner, and waits for everything it started to be gone. */
  const close = async () => {
    signalScript(child, 'SIGTERM')
    const deadline = Date.now() + CLOSING_KILL_AFTER_MS
    while (groupAlive(child) && Date.now() < deadline) await sleep(25)
    signalScript(child, 'SIGKILL')
    await done
  }
  return { done, stop, close }
}

interface Job {
  cancelled: boolean
  /** Set while it waits for a free place; ends the wait without a place. */
  stopWaiting?: () => void
  stop?: () => void
  close?: () => Promise<void>
  /** Settles once the workspace's state says how it ended. */
  ended: Promise<void>
}

const running = new Map<string, Job>()

/** How many setup scripts run at once: several installs together can swamp a Mac. */
let maxRunning = 3
let active = 0
const waiting: { job: Job; grant: () => void }[] = []

/** For tests: how many setup scripts may run at once. */
export function setMaxConcurrentSetups(max: number) {
  maxRunning = max
}

/** Whether a workspace's setup is waiting for another to finish. */
export const isSetupWaiting = (workspaceId: string) =>
  waiting.some((entry) => running.get(workspaceId) === entry.job)

/** Waits for a place to run in; false if the setup was cancelled while it waited. */
function takePlace(job: Job): Promise<boolean> {
  if (job.cancelled) return Promise.resolve(false)
  if (active < maxRunning) {
    active++
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const entry = { job, grant: () => resolve(true) }
    waiting.push(entry)
    job.stopWaiting = () => {
      const at = waiting.indexOf(entry)
      if (at >= 0) waiting.splice(at, 1)
      job.stopWaiting = undefined
      resolve(false)
    }
  })
}

/** Gives the place back, to the setup that has waited longest. */
function givePlace() {
  active--
  const next = waiting.shift()
  if (next) {
    active++
    next.job.stopWaiting = undefined
    next.grant()
  }
}
/** Set once the backend is stopping: no script starts after that. */
let closing = false

export const isSetupRunning = (workspaceId: string) => running.has(workspaceId)

/** One script of a workspace's setup or archive, where it runs and what it's told. */
export interface ScriptStep {
  /** The checkout's folder; '' for a script run in the workspace's folder. */
  folder: string
  script: string
  cwd: string
  env: Env
}

/**
 * The scripts a workspace runs for `key`, in order: in a project's workspace, each
 * repository's own in its checkout, then the project's in the workspace's folder.
 */
export function scriptSteps(
  db: Database,
  repo: RepoRow,
  workspace: WorkspaceRow,
  key: 'setupScript' | 'archiveScript',
): ScriptStep[] {
  const own = repo.kind === 'project'
  const members = own
    ? checkoutsOf(db, workspace).map(({ repo, folder, path, targetBranch }) => ({
        folder,
        script: repo[key]?.trim() ?? '',
        cwd: path,
        // What the repository's script expects in a workspace of its own.
        env: {
          ...environmentFor(db, repo.id),
          ...workspaceEnv(repo, { ...workspace, directoryPath: path, targetBranch }),
        },
      }))
    : []
  return [
    ...members,
    {
      folder: '',
      script: repo[key]?.trim() ?? '',
      cwd: workspace.directoryPath,
      env: { ...environmentFor(db, repo.id), ...workspaceEnv(repo, workspace) },
    },
  ].filter((step) => step.script)
}

/**
 * Runs the setup scripts in the workspace: non-interactive zsh, stdin
 * closed, output to the setup log. The workspace is `setting_up` while they run, then `ready`,
 * or `failed` with the first exit code that isn't 0. Without a script it goes straight to
 * `ready`.
 */
export async function runSetupScript(
  { db, logsDir, shellEnv = loginShellEnv }: SetupOptions,
  repo: RepoRow,
  workspace: WorkspaceRow,
): Promise<WorkspaceRow> {
  const update = async (values: Omit<Parameters<typeof db.write<'updateWorkspace'>>[1], 'id'>) =>
    (await db.write('updateWorkspace', { id: workspace.id, ...values })) ?? workspace

  const steps = scriptSteps(db, repo, workspace, 'setupScript')
  if (steps.length === 0) return update({ state: 'ready', error: null })
  if (running.has(workspace.id)) return workspace

  // Registered before anything is awaited, so it can be cancelled from the first moment.
  const ended = Promise.withResolvers<void>()
  const job: Job = { cancelled: closing, ended: ended.promise }
  running.set(workspace.id, job)
  let held = false
  try {
    // Waits its turn: the workspace keeps the state it had until it can start.
    held = await takePlace(job)
    const logDir = join(logsDir, 'workspaces', workspace.id)
    await mkdir(logDir, { recursive: true })
    const logPath = join(logDir, 'setup.log')
    await update({ state: 'setting_up', error: null, setupLogPath: logPath })

    const log = createWriteStream(logPath, { flags: 'w' })
    const base = await shellEnv()
    let code: number | string = 'cancelled'
    let failed = ''
    for (const step of steps) {
      if (job.cancelled) break
      if (step.folder) log.write(`\n# ${step.folder}\n`)
      const started = spawnScript(step.script, step.cwd, { ...base, ...step.env }, log)
      job.stop = started.stop
      job.close = started.close
      code = await started.done
      failed = step.folder
      if (code !== 0) break
    }

    const succeeded = code === 0 && !job.cancelled
    const which = failed ? `The setup script of ${failed}` : 'The setup script'
    const error = job.cancelled
      ? closing
        ? 'Setup was stopped when Batonstand closed.'
        : 'Setup was cancelled.'
      : typeof code === 'number'
        ? `${which} failed (exit code ${code}).`
        : `${which} couldn’t run: ${code}`
    await new Promise<void>((resolve) =>
      log.end(`\n${succeeded ? 'Setup finished.' : error}\n`, () => resolve()),
    )
    running.delete(workspace.id)
    return await (succeeded
      ? update({ state: 'ready', error: null })
      : update({ state: 'failed', error }))
  } finally {
    if (held) givePlace()
    // Another setup may have started once this one stopped counting as running.
    if (running.get(workspace.id) === job) running.delete(workspace.id)
    ended.resolve()
  }
}

/** Whether a workspace has anything to set up with. */
export const hasSetup = (db: Database, repo: RepoRow, workspace: WorkspaceRow) =>
  scriptSteps(db, repo, workspace, 'setupScript').length > 0

/** Stops a running setup script and everything it started. False if none was running. */
export function cancelSetupScript(workspaceId: string): boolean {
  const job = running.get(workspaceId)
  if (!job) return false
  job.cancelled = true
  job.stopWaiting?.()
  job.stop?.()
  return true
}

/** Cancels a workspace's setup, if it's running, and waits until it has ended. */
export async function stopSetupScript(workspaceId: string): Promise<void> {
  const job = running.get(workspaceId)
  if (!job) return
  cancelSetupScript(workspaceId)
  await job.ended
}

/** Stops every running setup script and everything it started (the backend is stopping). */
export async function closeSetupScripts(): Promise<void> {
  closing = true
  await Promise.all(
    [...running.values()].map(async (job) => {
      job.cancelled = true
      job.stopWaiting?.()
      await job.close?.()
      await job.ended
    }),
  )
}
