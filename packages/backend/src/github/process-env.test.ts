import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { GitHubStatus } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubAuth } from './auth.ts'
import {
  createGitHubProcessEnv,
  githubVariables,
  PROCESS_TOKEN_VALID_FOR_MS,
} from './process-env.ts'

/** What `git credential fill` answers for `host` in `env`. */
function credentialFill(env: Record<string, string>, host = 'github.com'): string {
  return execFileSync('git', ['credential', 'fill'], {
    input: `protocol=https\nhost=${host}\npath=acme/widgets.git\n\n`,
    env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false', SSH_ASKPASS: '' },
    encoding: 'utf8',
  })
}

const base = (): Record<string, string> => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: process.env.HOME ?? '/',
})

describe('githubVariables', () => {
  it('gives gh the token and git a helper that answers for github.com with it', () => {
    const env = { ...base(), ...githubVariables(base(), 'ghu_secret') }
    expect(env.GH_TOKEN).toBe('ghu_secret')
    const answer = credentialFill(env)
    expect(answer).toContain('username=x-access-token')
    expect(answer).toContain('password=ghu_secret')
  })

  it('follows GH_TOKEN, so changing it in a shell changes what git uses', () => {
    const env = { ...base(), ...githubVariables(base(), 'ghu_secret'), GH_TOKEN: 'ghu_mine' }
    expect(credentialFill(env)).toContain('password=ghu_mine')
  })

  it('leaves other hosts alone', () => {
    const env = { ...base(), ...githubVariables(base(), 'ghu_secret') }
    expect(() => credentialFill(env, 'gitlab.example')).toThrow()
  })

  it('keeps GIT_CONFIG_* the user set', () => {
    const mine = {
      ...base(),
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'Mona',
    }
    const env = { ...mine, ...githubVariables(mine, 'ghu_secret') }
    expect(env.GIT_CONFIG_COUNT).toBe('3')
    expect(execFileSync('git', ['config', 'user.name'], { env, encoding: 'utf8' }).trim()).toBe(
      'Mona',
    )
    expect(credentialFill(env)).toContain('password=ghu_secret')
  })

  it('adds the bundled tools after the user’s PATH, and nothing else when signed out', () => {
    expect(githubVariables({ PATH: '/opt/homebrew/bin:/usr/bin' }, undefined, '/App/bin')).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin:/App/bin',
    })
    expect(githubVariables({ PATH: '/usr/bin' }, undefined)).toEqual({})
  })
})

describe('createGitHubProcessEnv', () => {
  function fakeAuth(token: string | undefined) {
    const listeners = new Set<(status: GitHubStatus) => void>()
    const auth = {
      current: token,
      token: vi.fn(async () => auth.current),
      watch: (listener: (status: GitHubStatus) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      publish: (status: GitHubStatus) => {
        for (const listener of listeners) listener(status)
      },
    }
    return auth
  }

  it('asks for a token that lasts, and drops it on sign-out', async () => {
    const auth = fakeAuth('ghu_one')
    const processEnv = createGitHubProcessEnv({ toolsDir: '/App/bin' })
    expect((await processEnv.forProcess(base())).GH_TOKEN).toBeUndefined()

    processEnv.attach(auth as unknown as GitHubAuth)
    const env = await processEnv.forProcess(base())
    expect(env.GH_TOKEN).toBe('ghu_one')
    expect(env.PATH?.endsWith(':/App/bin')).toBe(true)
    expect(auth.token).toHaveBeenCalledWith(PROCESS_TOKEN_VALID_FOR_MS)
    expect(processEnv.forProcessNow(base()).GH_TOKEN).toBe('ghu_one')

    auth.current = undefined
    auth.publish({ source: 'app', state: 'signed_out' })
    expect(processEnv.forProcessNow(base()).GH_TOKEN).toBeUndefined()
    processEnv.close()
  })
})

describe('a process that is already running', () => {
  const run = promisify(execFile)
  let auth: { current: string | undefined }
  let processEnv: ReturnType<typeof createGitHubProcessEnv>

  beforeEach(() => {
    const state = { current: 'ghu_one' as string | undefined }
    auth = state
    processEnv = createGitHubProcessEnv()
    processEnv.attach({
      token: async () => state.current,
      watch: () => () => {},
    } as unknown as GitHubAuth)
  })

  afterEach(() => processEnv.close())

  /** Not the synchronous kind: the token is served from this process. */
  async function shell(program: string, script: string, env: Record<string, string>) {
    return (await run(program, ['-c', script], { env })).stdout.trim()
  }

  const fill =
    "printf 'protocol=https\\nhost=github.com\\n\\n' | GIT_TERMINAL_PROMPT=0 git credential fill"

  it('gets the new token from git’s helper', async () => {
    const env = await processEnv.forProcess(base())
    auth.current = 'ghu_two'
    expect(await shell('/bin/sh', fill, env)).toContain('password=ghu_two')
  })

  it('keeps the token it started with when the new one can’t be had', async () => {
    const env = await processEnv.forProcess(base())
    auth.current = undefined
    expect(await shell('/bin/sh', fill, env)).toContain('password=ghu_one')
    processEnv.close()
    expect(await shell('/bin/sh', fill, env)).toContain('password=ghu_one')
  })

  it.each(['/bin/sh', '/bin/zsh'])('brings GH_TOKEN up to date in %s', async (program) => {
    const env = await processEnv.forProcess(base())
    auth.current = 'ghu_two'
    const script = 'set -eu; f() { . "$CLAUDE_ENV_FILE"; }; f; sh -c \'echo "$GH_TOKEN"\''
    expect(await shell(program, script, env)).toBe('ghu_two')
  })

  it('leaves a GH_TOKEN the user set', async () => {
    const env = { ...(await processEnv.forProcess(base())), GH_TOKEN: 'ghu_mine' }
    auth.current = 'ghu_two'
    expect(await shell('/bin/sh', '. "$CLAUDE_ENV_FILE"; echo "$GH_TOKEN"', env)).toBe('ghu_mine')
  })

  it('still runs the user’s own CLAUDE_ENV_FILE', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'baton-test-'))
    const theirs = join(folder, 'mine.sh')
    writeFileSync(theirs, 'MINE=yes\n')
    const env = await processEnv.forProcess({ ...base(), CLAUDE_ENV_FILE: theirs })
    expect(await shell('/bin/sh', '. "$CLAUDE_ENV_FILE"; echo "$MINE"', env)).toBe('yes')
    // Started from inside another Batonstand: still theirs, not that app's.
    const nested = await processEnv.forProcess(env)
    expect(nested.BATONSTAND_USER_CLAUDE_ENV_FILE).toBe(theirs)
    rmSync(folder, { recursive: true })
  })

  it('removes its folder when closed', async () => {
    const env = await processEnv.forProcess(base())
    const folder = dirname(env.BATONSTAND_GITHUB_SOCKET ?? '')
    expect(existsSync(folder)).toBe(true)
    processEnv.close()
    expect(existsSync(folder)).toBe(false)
  })
})
