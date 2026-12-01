import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_FILE_BYTES, MAX_SEARCH_MATCHES } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createContentSearch, MAX_LINE_CHARS, toMatch } from './grep.ts'
import { rankFiles, withFolders } from './rank.ts'
import { workerRanker } from './ranker.ts'
import { createFileReader } from './read.ts'
import { createFileSearch } from './search.ts'

/** Quick open, search in files and reading a found file. */

const rgPath = fileURLToPath(
  new URL(`../../../../resources/rg/${process.arch}/rg`, import.meta.url),
)

const dir = fixtureDir()
let db: Database
let tree: string
let workspaceId: string

const write = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(tree, path)), { recursive: true })
  writeFileSync(join(tree, path), content)
}

beforeAll(async () => {
  tree = initRepo(dir.path('tree'))
  write('.gitignore', '*.log\n')
  write('package.json', '{ "name": "acme" }\n')
  write('src/components/Button.tsx', 'export function Button() {\n  return "needle"\n}\n')
  write('src/index.ts', "import { Button } from './components/Button'\n// Needle, needles\n")
  write('gone.txt', 'x')
  runGit(tree, 'add', '-A')
  runGit(tree, 'commit', '--quiet', '-m', 'Files')

  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = await db.write('createRepo', { name: 'acme', rootPath: tree })
  const workspace = await db.write('createWorkspace', {
    repoId: repo.id,
    name: 'tree',
    branch: 'main',
    directoryPath: tree,
  })
  workspaceId = workspace.id
  await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
})

afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('ranking files', () => {
  const paths = withFolders([
    'package.json',
    'src/components/Button.tsx',
    'src/components/ButtonGroup.tsx',
    'src/button.css',
    'docs/buttons.md',
    'src/index.ts',
  ])
  const found = (query: string) => rankFiles(paths, query).map((f) => f.path)

  it('lists folders too, and the top of the tree first', () => {
    expect(found('').slice(0, 3)).toEqual(['docs/', 'src/', 'package.json'])
    expect(paths).toContain('src/components/')
  })

  it('prefers matches in the name, and a path typed in full', () => {
    expect(found('button')[0]).toMatch(/button\.css|Button\.tsx/)
    expect(found('button')).not.toContain('package.json')
    expect(found('src/components')[0]).toBe('src/components/')
    expect(found('zzz')).toEqual([])
  })

  it('says which characters matched', () => {
    const [first] = rankFiles(paths, 'index')
    expect(first).toEqual({ path: 'src/index.ts', indices: [4, 5, 6, 7, 8] })
  })

  it('searches the workspace, leaving out ignored and deleted files', async () => {
    write('new file.txt', 'x')
    write('debug.log', 'needle')
    rmSync(join(tree, 'gone.txt'))
    const search = createFileSearch(db)
    const all = (await search(workspaceId, '')).map((f) => f.path)
    expect(all).toContain('new file.txt')
    expect(all).toContain('src/')
    expect(all).toContain('.gitignore')
    expect(all).not.toContain('debug.log')
    expect(all).not.toContain('gone.txt')
  })

  it('leaves folders out of quick open', async () => {
    const search = createFileSearch(db)
    const files = await search(workspaceId, 'comp', { filesOnly: true })
    expect(files.map((f) => f.path)).toEqual(['src/components/Button.tsx'])
  })

  it('ranks the same in its own thread, and sees new files', async () => {
    const ranker = workerRanker(new URL('./search-worker.ts', import.meta.url))
    const listing = { all: 'a/one.ts\0two.ts\0', deleted: '' }
    expect((await ranker.rank('x', listing, 'one', false))[0]?.path).toBe('a/one.ts')
    expect(await ranker.rank('x', listing, 'three', false)).toEqual([])
    const next = { all: 'a/one.ts\0three.ts\0two.ts\0', deleted: 'two.ts\0' }
    expect(await ranker.rank('x', next, '', true)).toEqual([
      { path: 'three.ts', indices: [] },
      { path: 'a/one.ts', indices: [] },
    ])
  })

  it('says so when its thread can’t run', async () => {
    const ranker = workerRanker(new URL('./no-such-worker.ts', import.meta.url))
    await expect(ranker.rank('x', { all: 'a\0', deleted: '' }, 'a', false)).rejects.toThrow()
    // And tries again with a new one.
    await expect(ranker.rank('x', { all: 'a\0', deleted: '' }, 'a', false)).rejects.toThrow()
  })
})

describe('searching in files', () => {
  const search = (query: string, options: object = {}) =>
    createContentSearch(db, rgPath)({ workspaceId, query, ...options })
  const lines = async (query: string, options: object = {}) =>
    (await search(query, options)).matches.map((m) => `${m.path}:${m.line}`)

  it('finds lines in any case, leaving out ignored files', async () => {
    const { matches, truncated } = await search('needle')
    expect(truncated).toBe(false)
    expect(matches).toEqual([
      { path: 'src/components/Button.tsx', line: 2, text: 'return "needle"', ranges: [[8, 14]] },
      {
        path: 'src/index.ts',
        line: 2,
        text: '// Needle, needles',
        ranges: [
          [3, 9],
          [11, 17],
        ],
      },
    ])
  })

  it('can match case, whole words and regular expressions', async () => {
    expect(await lines('Needle', { caseSensitive: true })).toEqual(['src/index.ts:2'])
    const whole = await search('needle', { wholeWord: true })
    expect(whole.matches.map((m) => m.ranges.length)).toEqual([1, 1])
    expect(await lines('need.e"$', { regex: true })).toEqual(['src/components/Button.tsx:2'])
    // Plain text unless asked.
    expect(await lines('need.e')).toEqual([])
  })

  it('looks in hidden files but not in .git, and takes a query like a flag as text', async () => {
    write('.github/workflows/ci.yml', 'run: pnpm --frozen-lockfile\n')
    expect(await lines('--frozen')).toEqual(['.github/workflows/ci.yml:1'])
    expect(await lines('repositoryformatversion')).toEqual([])
  })

  it('says what is wrong with a bad expression', async () => {
    await expect(search('(', { regex: true })).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('unclosed group'),
    })
  })

  it('stops at a limit', async () => {
    for (let file = 0; file < 8; file++) write(`many/${file}.txt`, 'hay\n'.repeat(200))
    const { matches, truncated } = await search('hay')
    expect(matches).toHaveLength(MAX_SEARCH_MATCHES)
    expect(truncated).toBe(true)
    rmSync(join(tree, 'many'), { recursive: true })
  })

  it('cuts a long line around its match, counting characters rather than bytes', () => {
    const line = `${'é'.repeat(1000)}needle${'x'.repeat(1000)}`
    const match = toMatch('a', 1, `${line}\n`, [{ start: 2000, end: 2006 }])
    expect(match.text).toHaveLength(MAX_LINE_CHARS)
    const [[from, to] = [0, 0]] = match.ranges
    expect(match.text.slice(from, to)).toBe('needle')
  })

  it('says when ripgrep isn’t there', async () => {
    const missing = createContentSearch(db, dir.path('no-rg'))
    await expect(missing({ workspaceId, query: 'x' })).rejects.toThrow('ripgrep')
  })
})

describe('reading a file', () => {
  const read = (path: string) => createFileReader(db)(workspaceId, path)

  it('gives its text', async () => {
    expect(await read('package.json')).toEqual({
      text: '{ "name": "acme" }\n',
      binary: false,
      truncated: false,
      size: 19,
    })
  })

  it('shows only the start of a large file, and nothing of a binary one', async () => {
    write('large.txt', 'a'.repeat(MAX_FILE_BYTES + 5))
    const large = await read('large.txt')
    expect(large).toMatchObject({ truncated: true, size: MAX_FILE_BYTES + 5 })
    expect(large.text).toHaveLength(MAX_FILE_BYTES)
    write('image.bin', Buffer.from([1, 0, 2]))
    expect(await read('image.bin')).toMatchObject({ binary: true, text: '' })
  })

  it('reads nothing outside the workspace', async () => {
    writeFileSync(dir.path('secret.txt'), 'secret')
    symlinkSync(dir.path('secret.txt'), join(tree, 'link.txt'))
    symlinkSync(dir.path(), join(tree, 'out'))
    for (const path of ['../secret.txt', dir.path('secret.txt'), 'link.txt', 'out/secret.txt']) {
      await expect(read(path)).rejects.toThrow('outside the workspace')
    }
    await expect(read('src')).rejects.toThrow('isn’t a file')
    await expect(read('nothing')).rejects.toThrow('isn’t there')
  })
})
