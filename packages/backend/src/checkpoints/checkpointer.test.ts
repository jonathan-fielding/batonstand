import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import {
  CHECKPOINT_REFS,
  diffCheckpoints,
  restoreCheckpoint,
  restorePaths,
  saveCheckpoint,
} from './checkpointer.ts'

let dir: ReturnType<typeof fixtureDir>
let repo: string

const write = (path: string, content: string | Buffer, root = repo) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}
const read = (path: string) => readFileSync(join(repo, path), 'utf8')
const has = (path: string) => existsSync(join(repo, path))
const remove = (path: string) => rmSync(join(repo, path), { recursive: true, force: true })

/** Every file on disk but git's own: its content, whether it runs, and where links point. */
function disk(root = repo): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (folder: string) => {
    for (const name of readdirSync(join(root, folder))) {
      if (name === '.git') continue
      const path = folder ? `${folder}/${name}` : name
      const info = lstatSync(join(root, path))
      if (info.isSymbolicLink()) files[path] = `link:${readlinkSync(join(root, path))}`
      else if (info.isDirectory()) walk(path)
      else {
        const mode = info.mode & 0o111 ? 'x' : '-'
        files[path] = `${mode}:${readFileSync(join(root, path)).toString('base64')}`
      }
    }
  }
  walk('')
  return files
}

/** Everything a restore must bring back: files, HEAD, branch, and what's staged. */
const state = () => ({
  files: disk(),
  head: runGit(repo, 'rev-parse', 'HEAD'),
  branch: runGit(repo, 'rev-parse', '--abbrev-ref', 'HEAD'),
  staged: runGit(repo, 'ls-files', '--stage'),
  status: runGit(repo, 'status', '--porcelain=v1', '--untracked-files=all'),
})

/** A checkout with every kind of change: staged, unstaged, untracked, ignored and deleted. */
function mixedChanges() {
  write('.gitignore', '*.log\n/secret/\n.env\n')
  write('tracked.txt', 'one\ntwo\nthree\n')
  write('to-delete.txt', 'delete me\n')
  write('to-stage-delete.txt', 'staged delete\n')
  write('renamed-from.txt', 'a file that moves\nwith a few lines\nto be recognised\n')
  write('run.sh', '#!/bin/sh\n')
  chmodSync(join(repo, 'run.sh'), 0o755)
  write('binary.bin', Buffer.from([0, 1, 2, 3, 255]))
  symlinkSync('tracked.txt', join(repo, 'link'))
  runGit(repo, 'add', '-A')
  runGit(repo, 'commit', '--quiet', '-m', 'Files')

  // Staged, then changed again on disk.
  write('tracked.txt', 'one\nstaged\nthree\n')
  runGit(repo, 'add', 'tracked.txt')
  write('tracked.txt', 'one\nstaged\non disk\n')
  write('new-staged.txt', 'staged new file\n')
  runGit(repo, 'add', 'new-staged.txt')
  // Deleted on disk only, and deleted in the index.
  unlinkSync(join(repo, 'to-delete.txt'))
  runGit(repo, 'rm', '--quiet', 'to-stage-delete.txt')
  // Untracked, including awkward names.
  write('untracked.txt', 'untracked\n')
  write('notes/deep/ idea with spaces .md', 'idea\n')
  write('naïve-€.txt', 'unicode\n')
  write('line\nbreak.txt', 'newline in the name\n')
  write('-dash.txt', 'dash\n')
  // Ignored.
  write('debug.log', 'ignored log\n')
  write('.env', 'TOKEN=1\n')
  write('secret/key', 'ignored folder\n')
}

/** What an agent might do to that checkout. */
function wreck() {
  write('tracked.txt', 'rewritten\n')
  write('to-delete.txt', 'back again\n')
  remove('untracked.txt')
  remove('notes')
  remove('naïve-€.txt')
  remove('line\nbreak.txt')
  remove('-dash.txt')
  remove('new-staged.txt')
  remove('binary.bin')
  remove('link')
  write('link', 'now a file\n')
  chmodSync(join(repo, 'run.sh'), 0o644)
  write('agent/made/this.ts', 'new\n')
  write('top-level-new.txt', 'new\n')
  runGit(repo, 'add', '-A')
}

beforeEach(() => {
  dir = fixtureDir()
  repo = initRepo(dir.path('repo'))
})
afterEach(() => dir.cleanup())

describe('save', () => {
  it('changes nothing: not HEAD, the branch, the index or a file', async () => {
    mixedChanges()
    const before = state()
    const index = readFileSync(join(repo, '.git/index'))
    const saved = await saveCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(readFileSync(join(repo, '.git/index')).equals(index)).toBe(true)
    expect(runGit(repo, 'rev-parse', `${CHECKPOINT_REFS}one`)).toBe(saved.commit)
    expect(saved.head).toBe(before.head)
    expect(saved.branch).toBe('refs/heads/main')
    expect(readdirSync(join(repo, '.git/batonstand-checkpoint-tmp'))).toEqual([])
    // Not part of any branch.
    expect(runGit(repo, 'log', '--oneline', '--branches').split('\n')).toHaveLength(2)
  })

  it('holds tracked, untracked and staged files, and no ignored ones', async () => {
    mixedChanges()
    const saved = await saveCheckpoint(repo, 'one')
    const files = runGit(repo, 'ls-tree', '-r', '-z', '--name-only', saved.worktreeTree).split('\0')
    expect(files).toEqual(
      expect.arrayContaining(['untracked.txt', 'new-staged.txt', 'line\nbreak.txt', '-dash.txt']),
    )
    for (const left of ['debug.log', '.env', 'secret/key', 'to-delete.txt']) {
      expect(files).not.toContain(left)
    }
    expect(runGit(repo, 'show', `${saved.worktreeTree}:tracked.txt`)).toBe('one\nstaged\non disk')
    expect(runGit(repo, 'show', `${saved.indexTree}:tracked.txt`)).toBe('one\nstaged\nthree')
  })

  it('keeps what was staged and the commit through git’s cleanup', async () => {
    write('a.txt', 'only ever staged\n')
    runGit(repo, 'add', 'a.txt')
    write('a.txt', 'on disk\n')
    await saveCheckpoint(repo, 'one')
    runGit(repo, 'reset', '--quiet')
    runGit(repo, 'commit', '--quiet', '--amend', '-m', 'Rewritten')
    runGit(repo, 'reflog', 'expire', '--expire=now', '--all')
    runGit(repo, 'gc', '--quiet', '--prune=now')
    await restoreCheckpoint(repo, 'one')
    expect(runGit(repo, 'show', ':a.txt')).toBe('only ever staged')
    expect(read('a.txt')).toBe('on disk\n')
    expect(runGit(repo, 'log', '-1', '--format=%s')).toBe('Initial commit')
  })

  it('refuses a taken id unless forced', async () => {
    await saveCheckpoint(repo, 'one')
    await expect(saveCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'exists' })
    await expect(saveCheckpoint(repo, 'one', { force: true })).resolves.toBeDefined()
    await expect(saveCheckpoint(repo, '../x')).rejects.toMatchObject({ code: 'failed' })
  })

  it('refuses a folder that isn’t the top of its own checkout', async () => {
    mkdirSync(join(repo, 'inner'))
    await expect(saveCheckpoint(join(repo, 'inner'), 'one')).rejects.toMatchObject({
      code: 'not_root',
    })
    await expect(saveCheckpoint(dir.root, 'one')).rejects.toMatchObject({ code: 'not_root' })
  })

  it('refuses during a merge with conflicts', async () => {
    runGit(repo, 'switch', '--quiet', '-c', 'other')
    write('README.md', 'theirs\n')
    runGit(repo, 'commit', '--quiet', '-am', 'Theirs')
    runGit(repo, 'switch', '--quiet', 'main')
    write('README.md', 'ours\n')
    runGit(repo, 'commit', '--quiet', '-am', 'Ours')
    expect(() => runGit(repo, 'merge', 'other')).toThrow()
    await expect(saveCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'busy' })
    // The merge is abandoned but the conflict stays in the index.
    unlinkSync(join(repo, '.git/MERGE_HEAD'))
    await expect(saveCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'conflicts' })
  })

  it('captures files marked “assume unchanged” as they are on disk', async () => {
    runGit(repo, 'update-index', '--assume-unchanged', 'README.md')
    write('README.md', 'local edit\n')
    const saved = await saveCheckpoint(repo, 'one')
    expect(runGit(repo, 'show', `${saved.worktreeTree}:README.md`)).toBe('local edit')
    write('README.md', 'changed later\n')
    await restoreCheckpoint(repo, 'one')
    expect(read('README.md')).toBe('local edit\n')
    // The mark is still the user's.
    expect(runGit(repo, 'ls-files', '-v', 'README.md')).toBe('h README.md')
  })

  it('leaves a sparse checkout’s absent files absent', async () => {
    write('kept/a.txt', 'a\n')
    write('left/b.txt', 'b\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Folders')
    runGit(repo, 'sparse-checkout', 'set', 'kept')
    const before = state()
    await saveCheckpoint(repo, 'one')
    write('kept/a.txt', 'changed\n')
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(has('left')).toBe(false)
  })

  it('works before the first commit, and won’t restore that', async () => {
    const empty = dir.path('empty')
    mkdirSync(empty)
    runGit(empty, 'init', '--quiet')
    write('a.txt', 'a\n', empty)
    const saved = await saveCheckpoint(empty, 'one')
    expect(saved.head).toBeUndefined()
    await expect(restoreCheckpoint(empty, 'one')).rejects.toMatchObject({ code: 'failed' })
  })
})

describe('restore', () => {
  it('brings back untracked, staged, deleted and changed files exactly', async () => {
    mixedChanges()
    const before = state()
    await saveCheckpoint(repo, 'one')
    wreck()
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(has('agent')).toBe(false)
  })

  it('does the same after the agent committed, and after it committed everything away', async () => {
    mixedChanges()
    const before = state()
    await saveCheckpoint(repo, 'one')
    wreck()
    runGit(repo, 'commit', '--quiet', '-m', 'Agent work')
    runGit(repo, 'rm', '-r', '--quiet', '.')
    runGit(repo, 'commit', '--quiet', '-m', 'Remove everything')
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
  })

  it('leaves ignored files as they are, new or changed since', async () => {
    mixedChanges()
    await saveCheckpoint(repo, 'one')
    write('.env', 'TOKEN=2\n')
    write('later.log', 'new ignored\n')
    write('secret/other', 'new ignored\n')
    remove('debug.log')
    await restoreCheckpoint(repo, 'one')
    expect(read('.env')).toBe('TOKEN=2\n')
    expect(has('later.log')).toBe(true)
    expect(has('secret/other')).toBe(true)
    expect(has('debug.log')).toBe(false)
  })

  it('keeps ignored files when the ignore rules were changed since', async () => {
    mixedChanges()
    const before = state()
    await saveCheckpoint(repo, 'one')
    // The agent stops ignoring them, and even commits one.
    write('.gitignore', '# nothing\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Commit the secrets')
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(read('.env')).toBe('TOKEN=1\n')
    expect(read('secret/key')).toBe('ignored folder\n')
  })

  it('never removes a file that’s ignored now, even if the checkpoint wouldn’t ignore it', async () => {
    mixedChanges()
    const before = state()
    await saveCheckpoint(repo, 'one')
    // A secret added later, with the rule that keeps it out of git and out of checkpoints.
    write('.gitignore', '*.log\n/secret/\n.env\n*.pem\n')
    write('key.pem', 'only copy\n')
    write('out/.gitignore', 'result.txt\n')
    write('out/result.txt', 'made after the checkpoint\n')
    await restoreCheckpoint(repo, 'one')
    expect(read('key.pem')).toBe('only copy\n')
    expect(read('out/result.txt')).toBe('made after the checkpoint\n')
    expect(has('out/.gitignore')).toBe(false)
    // Everything else is as it was.
    remove('key.pem')
    remove('out')
    expect(state()).toEqual(before)
  })

  it('removes only what a checkpoint saved first would hold', async () => {
    mixedChanges()
    await saveCheckpoint(repo, 'one')
    wreck()
    write('.gitignore', '*.log\n/secret/\n.env\ncache/\n')
    write('cache/data', 'ignored when the safety checkpoint is taken\n')
    const wrecked = state()
    await saveCheckpoint(repo, 'safety')
    await restoreCheckpoint(repo, 'one')
    await restoreCheckpoint(repo, 'safety')
    expect(state()).toEqual(wrecked)
  })

  it('doesn’t replace a file that’s ignored now, even one the checkpoint holds', async () => {
    write('settings.local', 'saved while it wasn’t ignored\n')
    await saveCheckpoint(repo, 'one')
    write('.gitignore', '*.local\n')
    write('settings.local', 'only copy of this\n')
    await restoreCheckpoint(repo, 'one')
    expect(read('settings.local')).toBe('only copy of this\n')
    expect(has('.gitignore')).toBe(false)
  })

  it('swaps folders and files back', async () => {
    write('thing', 'a file\n')
    write('folder/inner.txt', 'in a folder\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Files')
    write('loose', 'untracked file\n')
    write('pile/one', 'untracked folder\n')
    const before = state()
    await saveCheckpoint(repo, 'one')
    for (const path of ['thing', 'folder', 'loose', 'pile']) remove(path)
    write('thing/now-folder', 'x\n')
    write('folder', 'now a file\n')
    write('loose/now-folder', 'x\n')
    write('pile', 'now a file\n')
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
  })

  it('refuses to replace ignored files that are in the way', async () => {
    write('.gitignore', '*.log\n')
    write('data', 'a file\n')
    await saveCheckpoint(repo, 'one')
    remove('data')
    write('data/kept.log', 'ignored\n')
    await expect(restoreCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'blocked' })
    expect(read('data/kept.log')).toBe('ignored\n')
  })

  it('changes nothing, not even HEAD, when something is in the way', async () => {
    write('.gitignore', '*.log\n')
    write('data', 'a file\n')
    write('other.txt', 'kept\n')
    await saveCheckpoint(repo, 'one')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Later')
    remove('data')
    write('data/kept.log', 'ignored\n')
    write('other.txt', 'changed\n')
    write('extra.txt', 'new\n')
    const before = state()
    await expect(restoreCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'blocked' })
    expect(state()).toEqual(before)
  })

  it('doesn’t write through a link that now points outside', async () => {
    write('sub/file.txt', 'inside\n')
    await saveCheckpoint(repo, 'one')
    const outside = dir.path('outside')
    write('file.txt', 'not ours\n', outside)
    remove('sub')
    symlinkSync(outside, join(repo, 'sub'))
    await restoreCheckpoint(repo, 'one')
    expect(read('sub/file.txt')).toBe('inside\n')
    expect(lstatSync(join(repo, 'sub')).isDirectory()).toBe(true)
    expect(readFileSync(join(outside, 'file.txt'), 'utf8')).toBe('not ours\n')
  })

  it('touches only the files that differ, and nothing the second time', async () => {
    mixedChanges()
    await saveCheckpoint(repo, 'one')
    const old = new Date('2020-01-01T00:00:00Z')
    utimesSync(join(repo, 'untracked.txt'), old, old)
    utimesSync(join(repo, 'run.sh'), old, old)
    write('tracked.txt', 'changed\n')
    await restoreCheckpoint(repo, 'one')
    expect(statSync(join(repo, 'untracked.txt')).mtime).toEqual(old)
    expect(statSync(join(repo, 'run.sh')).mtime).toEqual(old)
    const restored = statSync(join(repo, 'tracked.txt')).mtimeMs
    const once = state()
    await restoreCheckpoint(repo, 'one')
    expect(statSync(join(repo, 'tracked.txt')).mtimeMs).toBe(restored)
    expect(state()).toEqual(once)
  })

  it('leaves nested repositories alone, with or without commits', async () => {
    const committed = initRepo(join(repo, 'vendor/lib'))
    const bare = join(repo, 'scratch')
    mkdirSync(bare)
    runGit(bare, 'init', '--quiet')
    write('scratch/work.txt', 'theirs\n')
    write('mine.txt', 'mine\n')
    const saved = await saveCheckpoint(repo, 'one')
    const files = runGit(repo, 'ls-tree', '-r', '--name-only', saved.worktreeTree)
    expect(files.split('\n')).toEqual(['README.md', 'mine.txt'])
    write('vendor/lib/README.md', 'edited\n')
    initRepo(join(repo, 'later'))
    remove('mine.txt')
    await restoreCheckpoint(repo, 'one')
    expect(read('mine.txt')).toBe('mine\n')
    expect(readFileSync(join(committed, 'README.md'), 'utf8')).toBe('edited\n')
    expect(read('scratch/work.txt')).toBe('theirs\n')
    expect(has('later/README.md')).toBe(true)
  })

  it('goes back to the saved branch, leaving the other one where it is', async () => {
    runGit(repo, 'switch', '--quiet', '-c', 'work')
    write('a.txt', 'a\n')
    const before = state()
    await saveCheckpoint(repo, 'one')
    runGit(repo, 'switch', '--quiet', '-c', 'elsewhere')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Elsewhere')
    const elsewhere = runGit(repo, 'rev-parse', 'elsewhere')
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(runGit(repo, 'rev-parse', 'elsewhere')).toBe(elsewhere)
  })

  it('stays on a branch that was renamed since', async () => {
    runGit(repo, 'switch', '--quiet', '-c', 'placeholder')
    await saveCheckpoint(repo, 'one')
    runGit(repo, 'branch', '--move', 'named')
    write('a.txt', 'a\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Work')
    await restoreCheckpoint(repo, 'one')
    expect(state().branch).toBe('named')
    expect(has('a.txt')).toBe(false)
    expect(runGit(repo, 'branch', '--format=%(refname:short)').split('\n')).toEqual([
      'main',
      'named',
    ])
  })

  it('won’t move another branch when the saved one was deleted', async () => {
    runGit(repo, 'switch', '--quiet', '-c', 'work')
    write('a.txt', 'a\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Work')
    await saveCheckpoint(repo, 'one')
    runGit(repo, 'switch', '--quiet', '-c', 'other', 'main')
    write('b.txt', 'b\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'Other')
    runGit(repo, 'branch', '--quiet', '-D', 'work')
    const before = state()
    await expect(restoreCheckpoint(repo, 'one')).rejects.toMatchObject({ code: 'blocked' })
    expect(state()).toEqual(before)
  })

  it('ends a half-done merge', async () => {
    runGit(repo, 'switch', '--quiet', '-c', 'other')
    write('README.md', 'theirs\n')
    runGit(repo, 'commit', '--quiet', '-am', 'Theirs')
    runGit(repo, 'switch', '--quiet', 'main')
    write('README.md', 'ours\n')
    runGit(repo, 'commit', '--quiet', '-am', 'Ours')
    const before = state()
    await saveCheckpoint(repo, 'one')
    expect(() => runGit(repo, 'merge', 'other')).toThrow()
    await restoreCheckpoint(repo, 'one')
    expect(state()).toEqual(before)
    expect(has('.git/MERGE_HEAD')).toBe(false)
  })

  it('works in a worktree, touching only it', async () => {
    const tree = dir.path('tree')
    runGit(repo, 'worktree', 'add', '--quiet', '-b', 'feature', tree)
    write('new.txt', 'in the worktree\n', tree)
    write('root-only.txt', 'in the main checkout\n')
    const root = state()
    const before = disk(tree)
    await saveCheckpoint(tree, 'one')
    rmSync(join(tree, 'new.txt'))
    write('other.txt', 'x\n', tree)
    await restoreCheckpoint(tree, 'one')
    expect(disk(tree)).toEqual(before)
    expect(state()).toEqual(root)
  })

  it('says when there’s no such checkpoint', async () => {
    await expect(restoreCheckpoint(repo, 'nope')).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('restoring some files', () => {
  it('puts back changed, deleted and new files, and leaves the rest', async () => {
    mixedChanges()
    await saveCheckpoint(repo, 'one')
    const before = state()
    write('tracked.txt', 'agent\n')
    remove('untracked.txt')
    write('new/file.txt', 'agent\n')
    write('top-level-new.txt', 'kept\n')
    await restorePaths(repo, 'one', ['tracked.txt', 'untracked.txt', 'new/file.txt'])
    expect(has('new')).toBe(false)
    expect(read('top-level-new.txt')).toBe('kept\n')
    remove('top-level-new.txt')
    expect(state()).toEqual(before)
  })

  it('unstages the agent’s version, and keeps its commits', async () => {
    write('a.txt', 'one\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '--quiet', '-m', 'a')
    await saveCheckpoint(repo, 'one')
    write('a.txt', 'two\n')
    write('b.txt', 'new\n')
    runGit(repo, 'add', '-A')
    await restorePaths(repo, 'one', ['a.txt', 'b.txt'])
    expect(runGit(repo, 'status', '--porcelain')).toBe('')
    write('a.txt', 'three\n')
    runGit(repo, 'commit', '--quiet', '-am', 'three')
    await restorePaths(repo, 'one', ['a.txt'])
    expect(read('a.txt')).toBe('one\n')
    expect(runGit(repo, 'log', '-1', '--format=%s')).toBe('three')
    expect(runGit(repo, 'status', '--porcelain')).toBe('M a.txt')
  })

  it('handles awkward names literally', async () => {
    write('*.txt', 'star\n')
    write('other.txt', 'other\n')
    runGit(repo, 'add', '-A')
    await saveCheckpoint(repo, 'one')
    write('*.txt', 'changed\n')
    write('other.txt', 'changed too\n')
    await restorePaths(repo, 'one', ['*.txt'])
    expect(read('*.txt')).toBe('star\n')
    expect(read('other.txt')).toBe('changed too\n')
  })

  it('leaves an ignored file alone and says so', async () => {
    write('a.local', 'saved\n')
    await saveCheckpoint(repo, 'one')
    write('.gitignore', '*.local\n')
    write('a.local', 'only copy\n')
    await expect(restorePaths(repo, 'one', ['a.local'])).rejects.toMatchObject({ code: 'blocked' })
    expect(read('a.local')).toBe('only copy\n')
  })
})

describe('diff', () => {
  it('lists each changed file with its line counts', async () => {
    write('edit.txt', 'one\ntwo\nthree\n')
    write('gone.txt', 'bye\n')
    write('move me.txt', 'a file that moves\nwith a few lines\nto be recognised\n')
    await saveCheckpoint(repo, 'start')
    write('edit.txt', 'one\n2\nthree\nfour\n')
    remove('gone.txt')
    write('moved here.txt', read('move me.txt'))
    remove('move me.txt')
    write('image.bin', Buffer.from([0, 0, 0, 1]))
    write('sub/new.txt', 'a\nb\n')
    write('ignored.log', 'x\n')
    write('.gitignore', '*.log\n')
    await saveCheckpoint(repo, 'end')
    const changes = await diffCheckpoints(repo, 'start', 'end')
    expect(changes.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: '.gitignore', status: 'A', linesAdded: 1, linesRemoved: 0, isBinary: false },
      { path: 'edit.txt', status: 'M', linesAdded: 2, linesRemoved: 1, isBinary: false },
      { path: 'gone.txt', status: 'D', linesAdded: 0, linesRemoved: 1, isBinary: false },
      { path: 'image.bin', status: 'A', linesAdded: 0, linesRemoved: 0, isBinary: true },
      {
        path: 'moved here.txt',
        oldPath: 'move me.txt',
        status: 'R',
        linesAdded: 0,
        linesRemoved: 0,
        isBinary: false,
      },
      { path: 'sub/new.txt', status: 'A', linesAdded: 2, linesRemoved: 0, isBinary: false },
    ])
    expect(await diffCheckpoints(repo, 'start', 'start')).toEqual([])
  })
})
