import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TerminalOutput, TerminalTab } from '@batonstand/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import type { GitHubAuth } from '../github/auth.ts'
import { createGitHubProcessEnv } from '../github/process-env.ts'
import { createTerminalService, RESTORED_NOTE, type TerminalService } from './service.ts'
import { parseShellMark, programName } from './shell-integration.ts'

/** Real shells (zsh), with a home folder of their own. */
const dir = fixtureDir()
const home = dir.path('home')
const dataDir = dir.path('data')
let db: Database
let repoId: string
let count = 0
let workspaceId: string
let cwd: string
let terminals: TerminalService
const size = { cols: 80, rows: 24 }
const env = {
  HOME: home,
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  SHELL: '/bin/zsh',
  USER: 'test',
}

beforeAll(async () => {
  mkdirSync(home)
  // The user's own startup files, in each place zsh looks.
  writeFileSync(join(home, '.zshenv'), 'export FROM_ZSHENV=env\n')
  writeFileSync(join(home, '.zprofile'), 'export FROM_ZPROFILE=profile\n')
  writeFileSync(join(home, '.zshrc'), 'export FROM_ZSHRC=rc\nPROMPT="ready> "\n')
  writeFileSync(join(home, '.zlogin'), 'export FROM_ZLOGIN=login\n')
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  repoId = (await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})
beforeEach(async () => {
  cwd = dir.path(`oak${++count}`)
  mkdirSync(cwd)
  const workspace = await db.write('createWorkspace', {
    repoId,
    name: `oak${count}`,
    branch: 'main',
    directoryPath: cwd,
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  workspaceId = workspace.id
  terminals = createTerminalService({ db, dataDir, env })
})
afterEach(() => terminals.closeAll())

/** Actions run in the same environment as the shells, with no wait for a killed one. */
const forActions = () =>
  createTerminalService({ db, dataDir, env, actionEnv: async () => env, killAfterMs: 300 })

async function until(check: () => boolean, what: () => string = () => '') {
  for (let i = 0; i < 3000 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(check(), what()).toBe(true)
}

/** Watches a terminal as a window does; `text` is everything it was sent. */
function watch(id: string) {
  const outputs: TerminalOutput[] = []
  const stop = terminals.subscribe(id, size, (output) => outputs.push(output))
  const text = () => outputs.map((o) => o.data).join('')
  const shows = (what: string | RegExp) =>
    until(
      () => (typeof what === 'string' ? text().includes(what) : what.test(text())),
      () => `waiting for ${what} in ${JSON.stringify(text())}`,
    )
  return { outputs, text, shows, stop }
}
const tab = () => terminals.list(workspaceId)[0] as TerminalTab
const run = (id: string, command: string) => terminals.write(id, `${command}\r`)

describe('terminals', () => {
  it('runs a shell in the workspace with the user’s startup files', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(
      id,
      'echo "$FROM_ZSHENV $FROM_ZPROFILE $FROM_ZSHRC $FROM_ZLOGIN|$PWD|$BATONSTAND_WORKSPACE_NAME"',
    )
    await screen.shows(`env profile rc login|${cwd}|oak${count}`)
    // Child shells start from the user's folder, with no integration of ours.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's, for the shell to expand
    run(id, 'echo "z=${ZDOTDIR-unset} h=${HISTFILE} n=${BATONSTAND_SHELL_NONCE-unset}"')
    await screen.shows(`z=unset h=${home}/.zsh_history n=unset`)
  })

  it('follows each command: what runs, and how it ended', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const seen: TerminalTab[] = []
    terminals.watch(workspaceId, ([first]) => first && seen.push(first))
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, 'FOO=1 /bin/sleep 1; false')
    await until(() => tab().command !== undefined)
    expect(tab()).toMatchObject({ command: 'FOO=1 /bin/sleep 1; false', program: 'sleep' })
    await until(() => tab().command === undefined)
    expect(tab().lastExit).toBe(1)
    run(id, 'true')
    await until(() => tab().lastExit === 0)
    expect(seen.some((t) => t.program === 'sleep')).toBe(true)
  })

  it('brings GH_TOKEN up to date before each command', async () => {
    let token = 'ghu_one'
    const githubEnv = createGitHubProcessEnv()
    githubEnv.attach({ token: async () => token, watch: () => () => {} } as unknown as GitHubAuth)
    await githubEnv.forProcess(env)
    terminals = createTerminalService({ db, dataDir, env, githubEnv })
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, 'echo "token=$GH_TOKEN."')
    await screen.shows('token=ghu_one.')
    token = 'ghu_two'
    run(id, `sh -c 'echo "token=$GH_TOKEN."'`)
    await screen.shows('token=ghu_two.')
    githubEnv.close()
  })

  it('ignores marks a program prints', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, `printf '\\e]633;Batonstand;Done;guess;42\\a'; echo printed`)
    await screen.shows('printed\r\n')
    await until(() => tab().lastExit === 0)
    expect(tab().lastExit).toBe(0)
  })

  it('replays a running command’s output to a window that comes back', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const first = watch(id)
    await first.shows('ready> ')
    run(id, 'for i in {1..40}; do echo "tick $i."; sleep 0.05; done')
    await first.shows('tick 3.')
    first.stop()
    const sent = first.outputs.length
    await new Promise((r) => setTimeout(r, 200))
    const again = watch(id)
    await again.shows('tick 40.')
    expect(again.outputs[0]?.kind).toBe('snapshot')
    // Nothing missing and nothing twice.
    const ticks = [...again.text().matchAll(/(?<!echo ")tick (\d+)\./g)].map((m) => Number(m[1]))
    expect(ticks).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
    expect(first.outputs).toHaveLength(sent)
  })

  it('keeps the history over a restart, and starts a new shell', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const before = watch(id)
    await before.shows('ready> ')
    run(id, 'echo remember-this; export GONE=1')
    await before.shows(/remember-this\r\n/)
    await terminals.closeAll()
    expect(existsSync(join(dataDir, 'terminals', `${id}.history`))).toBe(true)

    terminals = createTerminalService({ db, dataDir, env })
    expect(tab()).toMatchObject({ id, number: 1, running: false })
    const after = watch(id)
    await after.shows(RESTORED_NOTE)
    await after.shows(/Restored[\s\S]*ready> /)
    expect(after.text()).toContain('remember-this')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: zsh's, for the shell to expand
    run(id, 'echo "gone=${GONE-yes}"')
    await after.shows('gone=yes')
  })

  it('gives an agent what a terminal shows, as text, live or from its saved history', async () => {
    expect(terminals.output(workspaceId)).toBeUndefined()
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, 'printf "\\033[31mred\\033[0m\\nline-2\\n"')
    await screen.shows(/line-2\r\n/)
    await until(() => terminals.output(workspaceId)?.text.includes('line-2') ?? false)
    const live = terminals.output(workspaceId, { maxLines: 3 })
    expect(live?.terminal).toBe('terminal 1')
    expect(live?.text.split('\n')).toEqual(['red', 'line-2', 'ready>'])
    await terminals.closeAll()
    terminals = createTerminalService({ db, dataDir, env })
    // Not started again: read from the history, without colour codes.
    const saved = terminals.output(workspaceId, { source: 'terminal' })
    expect(saved?.text).toContain('red\nline-2')
    expect(saved?.text).not.toContain('\u001b')
    expect(terminals.output(workspaceId, { source: 'run_script' })).toBeUndefined()
  })

  it('says when the shell exits, and starts another on Return', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, 'exit 3')
    await screen.shows('The shell exited with code 3')
    await until(() => !tab().running)
    terminals.write(id, 'x')
    expect(tab().running).toBe(false)
    terminals.write(id, '\r')
    await until(() => tab().running)
    await screen.shows(/exited[\s\S]*ready> /)
  })

  it('passes on the size', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    terminals.resize(id, { cols: 101, rows: 33 })
    run(id, 'stty size')
    await screen.shows('33 101')
  })

  it('numbers up to five, reusing the lowest free', async () => {
    const made = []
    for (let i = 0; i < 5; i++) made.push(await terminals.create(workspaceId, size))
    expect(made.map((t) => t.number)).toEqual([1, 2, 3, 4, 5])
    await expect(terminals.create(workspaceId, size)).rejects.toThrow('Maximum 5')
    await terminals.close((made[1] as TerminalTab).id)
    expect((await terminals.create(workspaceId, size)).number).toBe(2)
  })

  it('removes a closed terminal’s history', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    const path = join(dataDir, 'terminals', `${id}.history`)
    await until(() => existsSync(path))
    expect(readFileSync(path, 'utf8')).toContain('ready>')
    await terminals.close(id)
    expect(existsSync(path)).toBe(false)
    expect(terminals.list(workspaceId)).toEqual([])
    expect(() => terminals.write(id, 'x')).toThrow('isn’t open')
  })

  it('keeps up with a flood of output', async () => {
    const { id } = await terminals.create(workspaceId, size)
    const screen = watch(id)
    await screen.shows('ready> ')
    run(id, 'seq 1 300000; echo flood-done')
    await screen.shows(/flood-done\r\n/)
  })
})

describe('the run script and actions', () => {
  let log: string
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  /** Records when it starts and when it's told to end, and runs until then. */
  const server = () =>
    `trap 'echo "stop $BATONSTAND_WORKSPACE_NAME" >> ${log}; exit' TERM
     echo "start $BATONSTAND_WORKSPACE_NAME" >> ${log}
     echo serving
     sleep 30 & wait`
  const configure = (values: {
    runScript?: string | null
    runMode?: 'concurrent' | 'nonconcurrent'
    actions?: { id: string; name: string; command: string }[]
    spotlightTesting?: boolean
  }) =>
    db.write('updateRepo', {
      id: repoId,
      runScript: null,
      runMode: 'concurrent',
      actions: [],
      spotlightTesting: false,
      ...values,
    })
  async function another() {
    const name = `elm${++count}`
    mkdirSync(dir.path(name))
    const workspace = await db.write('createWorkspace', {
      repoId,
      name,
      branch: 'main',
      directoryPath: dir.path(name),
    })
    await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
    return { id: workspace.id, name }
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  beforeEach(() => {
    log = dir.path(`runs${count}.log`)
    terminals = forActions()
  })

  it('runs in the workspace with its variables, and says how it ended', async () => {
    await configure({
      runScript: 'echo "$PWD|$BATONSTAND_WORKSPACE_NAME|$BATONSTAND_PORT|"; echo done; exit 4',
    })
    const started = await terminals.start(workspaceId, 'run', size)
    expect(started.action).toMatchObject({ id: 'run' })
    const screen = watch(started.id)
    const port = db.reads.getWorkspace(workspaceId)?.port as number
    expect((port - 55_000) % 10).toBe(0)
    await screen.shows(`${cwd}|oak${count}|${port}|`)
    await screen.shows('Exited with code 4.')
    expect(tab().action).toEqual({ id: 'run', state: 'stopped', exitCode: 4 })
    // Return doesn't run it again.
    terminals.write(started.id, '\r')
    expect(tab().running).toBe(false)
    // Running it again uses the same terminal.
    expect((await terminals.start(workspaceId, 'run', size)).id).toBe(started.id)
    expect(terminals.list(workspaceId)).toHaveLength(1)
  })

  it('gives each workspace ports of its own', async () => {
    const other = await another()
    const ports = [workspaceId, other.id].map((id) => db.reads.getWorkspace(id)?.port)
    expect(new Set(ports).size).toBe(2)
  })

  it('stops everything it started, killing what won’t end', async () => {
    const pidFile = dir.path(`pid${count}`)
    await configure({
      runScript: `/bin/sh -c 'trap "" TERM HUP; echo $$ > ${pidFile}; sleep 30' & wait`,
    })
    const { id } = await terminals.start(workspaceId, 'run', size)
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(alive(pid)).toBe(true)
    const stopped = terminals.stop(id)
    expect(tab().action?.state).toBe('stopping')
    await stopped
    expect(tab().action).toEqual({ id: 'run', state: 'stopped' })
    await until(() => !alive(pid))
  })

  it('stops every action running in a workspace, and says how many', async () => {
    await configure({
      runScript: server(),
      actions: [{ id: 'docs', name: 'Docs', command: 'sleep 30' }],
    })
    const other = await another()
    const a = await terminals.start(workspaceId, 'run', size)
    const b = await terminals.start(workspaceId, 'docs', size)
    const c = await terminals.start(other.id, 'run', size)
    await watch(a.id).shows('serving')
    await watch(c.id).shows('serving')
    expect(await terminals.stopActions(workspaceId)).toBe(2)
    expect(terminals.list(workspaceId).map((tab) => tab.action?.state)).toEqual([
      'stopped',
      'stopped',
    ])
    // The other workspace's run is its own.
    expect(terminals.list(other.id)[0]?.action?.state).toBe('running')
    expect(await terminals.stopActions(workspaceId)).toBe(0)
    expect(b.workspaceId).toBe(workspaceId)
  })

  it('runs one workspace at a time in non-concurrent mode', async () => {
    await configure({ runScript: server(), runMode: 'nonconcurrent' })
    const first = `oak${count}`
    const other = await another()
    const a = await terminals.start(workspaceId, 'run', size)
    await watch(a.id).shows('serving')
    const b = await terminals.start(other.id, 'run', size)
    // The first had ended before the second started.
    expect(tab().action?.state).toBe('stopped')
    await watch(b.id).shows('serving')
    expect(lines()).toEqual([`start ${first}`, `stop ${first}`, `start ${other.name}`])
  })

  it('leaves only the last of two starts running in non-concurrent mode', async () => {
    await configure({ runScript: server(), runMode: 'nonconcurrent' })
    const other = await another()
    const [a, b] = await Promise.all([
      terminals.start(workspaceId, 'run', size),
      terminals.start(other.id, 'run', size),
    ])
    await watch(b.id).shows('serving')
    expect(terminals.list(a.workspaceId)[0]?.action?.state).toBe('stopped')
    expect(terminals.list(b.workspaceId)[0]?.action?.state).toBe('running')
  })

  it('runs side by side in concurrent mode, and other actions are left alone', async () => {
    await configure({
      runScript: server(),
      actions: [{ id: 'watch', name: 'Watch', command: 'echo watching; sleep 30' }],
    })
    const other = await another()
    const a = await terminals.start(workspaceId, 'run', size)
    const b = await terminals.start(other.id, 'run', size)
    await watch(a.id).shows('serving')
    await watch(b.id).shows('serving')
    expect(terminals.list(workspaceId)[0]?.action?.state).toBe('running')

    await db.write('updateRepo', { id: repoId, runMode: 'nonconcurrent' })
    await watch((await terminals.start(other.id, 'watch', size)).id).shows('watching')
    expect(terminals.list(workspaceId)[0]?.action?.state).toBe('running')
    expect(terminals.list(other.id).map((t) => t.action?.state)).toEqual(['running', 'running'])
  })

  it('keeps its terminals apart from the shells, and drops those of removed actions', async () => {
    await configure({ actions: [{ id: 'test', name: 'Test', command: 'echo tested; sleep 30' }] })
    const { id } = await terminals.start(workspaceId, 'test', size)
    await watch(id).shows('tested')
    for (let i = 0; i < 5; i++) await terminals.create(workspaceId, size)
    expect(terminals.list(workspaceId).map((t) => t.number)).toEqual([1, 2, 3, 4, 5, 1000])
    await expect(terminals.start(workspaceId, 'run', size)).rejects.toThrow('no longer has')

    await configure({})
    await terminals.prune(repoId)
    expect(terminals.list(workspaceId).map((t) => t.number)).toEqual([1, 2, 3, 4, 5])
  })

  it('stops offering the run script once spotlight testing takes its place', async () => {
    await configure({ runScript: 'echo serving; sleep 30' })
    const { id } = await terminals.start(workspaceId, 'run', size)
    await watch(id).shows('serving')

    await configure({ runScript: 'echo serving; sleep 30', spotlightTesting: true })
    await terminals.prune(repoId)
    expect(terminals.list(workspaceId)).toEqual([])
    await expect(terminals.start(workspaceId, 'run', size)).rejects.toThrow('no longer has')
  })

  it('ends what’s running when the app closes, and doesn’t start it again', async () => {
    const pidFile = dir.path(`pid${count}`)
    await configure({ runScript: `echo $$ > ${pidFile}; echo serving; sleep 30` })
    const { id } = await terminals.start(workspaceId, 'run', size)
    await watch(id).shows('serving')
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await terminals.closeAll()
    await until(() => !alive(pid))

    terminals = forActions()
    const again = watch(id)
    await again.shows('Stopped.')
    expect(again.text()).toContain('serving')
    expect(again.text()).not.toContain(RESTORED_NOTE)
    expect(tab().action).toEqual({ id: 'run', state: 'stopped' })
  })
})

describe('shell marks', () => {
  it('finds the program in a command', () => {
    expect(programName('npm run dev')).toBe('npm')
    expect(programName('A=1 B="x" sudo -E env /usr/bin/make all')).toBe('make')
    expect(programName('time noglob ./scripts/run.sh')).toBe('run.sh')
    expect(programName('   ')).toBeUndefined()
    expect(programName('for i in 1 2; do sleep 1; done')).toBeUndefined()
  })

  it('reads only marks with this shell’s nonce', () => {
    expect(parseShellMark('Batonstand;Start;n;a; b', 'n')).toEqual({
      kind: 'start',
      command: 'a; b',
    })
    expect(parseShellMark('Batonstand;Done;n;2', 'n')).toEqual({ kind: 'done', exitCode: 2 })
    expect(parseShellMark('Batonstand;Done;other;2', 'n')).toBeUndefined()
    expect(parseShellMark('Other;Done;n;2', 'n')).toBeUndefined()
    expect(parseShellMark('Batonstand;Done;n;x', 'n')).toBeUndefined()
  })
})
