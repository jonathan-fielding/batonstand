import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { ProtocolError } from '@batonstand/protocol'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { githubRepo, initRepository, inspectRepository, listBranches } from './repository.ts'
import { fixtureDir, initRepo, runGit } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

async function errorFrom(path: string) {
  const error = await inspectRepository(path).then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ProtocolError)
  const { code, message } = error as ProtocolError
  return { code, message }
}

describe('inspectRepository', () => {
  it('refuses a folder that isn’t a git repository, saying what to do', async () => {
    mkdirSync(dir.path('plain'))
    expect(await errorFrom(dir.path('plain'))).toEqual({
      code: 'no_git_repository',
      message:
        '“plain” isn’t a git repository. Choose a folder that contains one, or run `git init` in it first.',
    })
  })

  it('refuses a missing folder and a relative path', async () => {
    expect((await errorFrom(dir.path('missing'))).code).toBe('not_found')
    expect((await errorFrom('relative/path')).code).toBe('invalid_input')
  })

  it('refuses a bare repository', async () => {
    runGit(dir.root, 'init', '--quiet', '--bare', 'bare.git')
    expect(await errorFrom(dir.path('bare.git'))).toMatchObject({
      code: 'not_a_git_repository',
      message: expect.stringContaining('bare'),
    })
  })

  it('takes a local repository without a remote, on its current branch', async () => {
    initRepo(dir.path('local'), 'trunk')
    expect(await inspectRepository(dir.path('local'))).toEqual({
      rootPath: dir.path('local'),
      name: 'local',
      remoteUrl: null,
      defaultBranch: 'trunk',
    })
  })

  it('takes a repository before its first commit', async () => {
    mkdirSync(dir.path('empty'))
    runGit(dir.path('empty'), 'init', '--quiet', '--initial-branch', 'dev')
    expect(await inspectRepository(dir.path('empty'))).toMatchObject({ defaultBranch: 'dev' })
  })

  it('uses the top-level folder when given a subfolder or a symlink', async () => {
    initRepo(dir.path('nested'))
    mkdirSync(dir.path('nested', 'src', 'deep'), { recursive: true })
    symlinkSync(dir.path('nested'), dir.path('link'))
    for (const path of [dir.path('nested', 'src', 'deep'), dir.path('link')]) {
      expect(await inspectRepository(path)).toMatchObject({
        rootPath: dir.path('nested'),
        name: 'nested',
      })
    }
  })

  it('reads origin’s URL and its default branch from a clone', async () => {
    initRepo(dir.path('upstream'), 'develop')
    runGit(dir.root, 'clone', '--quiet', '--bare', dir.path('upstream'), 'remote.git')
    runGit(dir.root, 'clone', '--quiet', dir.path('remote.git'), 'clone')
    runGit(dir.path('clone'), 'switch', '--quiet', '-c', 'feature')
    expect(await inspectRepository(dir.path('clone'))).toEqual({
      rootPath: dir.path('clone'),
      name: 'clone',
      remoteUrl: dir.path('remote.git'),
      defaultBranch: 'develop',
    })
  })

  it('falls back to the remote’s main branch without origin/HEAD, and to the first remote', async () => {
    initRepo(dir.path('no-head'), 'main')
    runGit(dir.path('no-head'), 'remote', 'add', 'upstream', dir.path('remote.git'))
    runGit(dir.path('no-head'), 'update-ref', 'refs/remotes/upstream/main', 'HEAD')
    runGit(dir.path('no-head'), 'switch', '--quiet', '-c', 'work')
    expect(await inspectRepository(dir.path('no-head'))).toMatchObject({
      remoteUrl: dir.path('remote.git'),
      defaultBranch: 'main',
    })
  })
})

describe('initRepository', () => {
  beforeEach(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_AUTHOR_NAME', 'Test')
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'test@example.invalid')
    vi.stubEnv('GIT_COMMITTER_NAME', 'Test')
    vi.stubEnv('GIT_COMMITTER_EMAIL', 'test@example.invalid')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('makes a folder a repository whose first commit has its files, less ignored ones', async () => {
    const path = dir.path('project')
    mkdirSync(path)
    writeFileSync(dir.path('project', 'index.js'), 'hi\n')
    writeFileSync(dir.path('project', '.gitignore'), '.env\n')
    writeFileSync(dir.path('project', '.env'), 'SECRET=1\n')
    await initRepository(path)
    expect(runGit(path, 'log', '--format=%s')).toBe('Initial commit')
    expect(runGit(path, 'ls-files').split('\n')).toEqual(['.gitignore', 'index.js'])
    expect(runGit(path, 'status', '--porcelain')).toBe('')
    expect((await inspectRepository(path)).name).toBe('project')
  })

  it('gives an empty folder an empty first commit', async () => {
    const path = dir.path('blank')
    mkdirSync(path)
    await initRepository(path)
    expect(runGit(path, 'rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('leaves a folder that is already in a repository alone', async () => {
    const path = initRepo(dir.path('existing'))
    mkdirSync(dir.path('existing', 'sub'))
    await initRepository(dir.path('existing', 'sub'))
    expect(existsSync(dir.path('existing', 'sub', '.git'))).toBe(false)
    expect(runGit(path, 'rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('leaves the folder as it was when the commit fails', async () => {
    const path = dir.path('nobody')
    mkdirSync(path)
    writeFileSync(dir.path('nobody', 'a.txt'), 'a\n')
    // No identity: git can't commit.
    vi.stubEnv('GIT_AUTHOR_NAME', '')
    vi.stubEnv('GIT_AUTHOR_EMAIL', '')
    vi.stubEnv('GIT_COMMITTER_NAME', '')
    vi.stubEnv('GIT_COMMITTER_EMAIL', '')
    vi.stubEnv('EMAIL', '')
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'user.useConfigOnly')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'true')
    const error = await initRepository(path).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ProtocolError)
    expect((error as ProtocolError).message).toContain('left as it was')
    expect(existsSync(dir.path('nobody', '.git'))).toBe(false)
  })

  it('won’t touch the home folder or the disk’s top folder', async () => {
    for (const path of [homedir(), '/']) {
      const error = await initRepository(path).catch((e: unknown) => e)
      expect((error as ProtocolError).code).toBe('invalid_input')
    }
  })
})

describe('githubRepo', () => {
  it('reads owner/name from GitHub https and ssh URLs', () => {
    expect(githubRepo('https://github.com/example/demo.git')).toBe('example/demo')
    expect(githubRepo('https://token@github.com/example/demo')).toBe('example/demo')
    expect(githubRepo('git@github.com:example/demo.git')).toBe('example/demo')
    expect(githubRepo('ssh://git@github.com/example/demo.git')).toBe('example/demo')
    expect(githubRepo('git@gitlab.com:example/demo.git')).toBeUndefined()
    expect(githubRepo('/local/path/remote.git')).toBeUndefined()
    expect(githubRepo(null)).toBeUndefined()
  })
})

describe('listBranches', () => {
  it('lists the remote’s branches, then local-only ones, without HEAD or repeats', async () => {
    const upstream = initRepo(dir.path('branches-upstream'))
    runGit(upstream, 'branch', 'release')
    const clone = dir.path('branches-clone')
    runGit(dir.root, 'clone', '--quiet', upstream, clone)
    runGit(clone, 'branch', 'local-idea')
    expect(await listBranches(clone)).toEqual(['main', 'release', 'local-idea'])
  })

  it('lists local branches when there is no remote', async () => {
    const repo = initRepo(dir.path('branches-local'))
    runGit(repo, 'branch', 'feature')
    expect(await listBranches(repo)).toEqual(['feature', 'main'])
  })
})
