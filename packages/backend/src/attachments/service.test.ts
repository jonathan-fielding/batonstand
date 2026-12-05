import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatMention } from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { enrichMessage as enrich } from '../sessions/enrich.ts'
import {
  type AttachmentService,
  createAttachmentService,
  KEEP_UNSENT_MS,
  storedName,
} from './service.ts'

/** The text alone: none of these messages runs a command. */
const enrichMessage = async (...args: Parameters<typeof enrich>) => (await enrich(...args)).prompt

/** Attached files, mentions and the block that tells the agent about them. */

const dir = fixtureDir()
let db: Database
let attachments: AttachmentService
let workspaceId: string
const tree = dir.path('worktree')

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = initRepo(dir.path('repo'))
  writeFileSync(join(repo, '.gitignore'), '*.log\n')
  runGit(repo, 'add', '.')
  runGit(repo, 'commit', '--quiet', '-m', 'Ignore')
  runGit(repo, 'worktree', 'add', '--quiet', '-b', 'oak', tree)
  const row = await db.write('createRepo', { name: 'repo', rootPath: repo })
  workspaceId = (
    await db.write('createWorkspace', {
      repoId: row.id,
      name: 'oak',
      branch: 'oak',
      directoryPath: tree,
    })
  ).id
  await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
  attachments = createAttachmentService(db, dir.path('drafts'))
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})
beforeEach(() => rmSync(join(tree, '.context'), { recursive: true, force: true }))

const base64 = (text: string) => Buffer.from(text).toString('base64')

describe('the attachment block', () => {
  it('is exactly this for a message with attached and mentioned files', async () => {
    // The fixture: a pasted text, a file from disk, a mentioned file, and one that's missing.
    mkdirSync(join(tree, 'src'), { recursive: true })
    writeFileSync(join(tree, 'src/app (old).ts'), 'x'.repeat(2048))
    const outside = dir.path('screen shot.png')
    writeFileSync(outside, Buffer.alloc(3 * 1024 * 1024 + 100_000))
    const pasted = await attachments.add({
      workspaceId,
      name: 'pasted_text_1.txt',
      data: base64('hello\n'),
    })
    const copied = await attachments.add({ workspaceId, path: outside })
    const message = `Compare ${formatMention('src/app (old).ts')} with ${formatMention('gone.md')}.`
    const prompt = await enrichMessage({
      message,
      first: false,
      workspace: {
        directory: tree,
        repoRoot: dir.path('repo'),
        branch: 'oak',
        placeholderBranch: false,
        targetBranch: 'main',
      },
      attachments: [pasted, copied],
    })
    const id = /assets\/([0-9a-f-]{36})\//
    expect(prompt.replace(new RegExp(id, 'g'), 'assets/<id>/')).toBe(
      `<system_instruction>
The user attached these files to their message. Read them before you start.
- .context/attachments/assets/<id>/pasted_text_1.txt (6 B)
- .context/attachments/assets/<id>/screen shot.png (3.1 MB)
</system_instruction>

<system_instruction>
The user mentioned these files in their message. Read them before you start.
- src/app (old).ts (2.0 KB)
- gone.md (unknown size)
</system_instruction>

Compare src/app (old).ts with gone.md.`,
    )
  })
})

describe('attached files', () => {
  it('are copied into the workspace, out of git’s sight', async () => {
    const outside = dir.path('notes.txt')
    writeFileSync(outside, 'notes')
    const file = await attachments.add({ workspaceId, path: outside })
    expect(file).toMatchObject({ kind: 'file', name: 'notes.txt', size: 5 })
    expect(file.path).toMatch(/^\.context\/attachments\/assets\/[0-9a-f-]{36}\/notes\.txt$/)
    expect(readFileSync(join(tree, file.path), 'utf8')).toBe('notes')
    expect(runGit(tree, 'status', '--porcelain', '--untracked-files=all')).not.toContain('.context')
    // A change to the original doesn't change what was attached.
    writeFileSync(outside, 'later')
    expect(readFileSync(join(tree, file.path), 'utf8')).toBe('notes')
  })

  it('refuse folders and files that aren’t there', async () => {
    await expect(attachments.add({ workspaceId, path: dir.path('repo') })).rejects.toThrow(
      'isn’t a file',
    )
    await expect(attachments.add({ workspaceId, path: dir.path('nope') })).rejects.toThrow(
      'can’t be read',
    )
    await expect(attachments.add({ workspaceId, path: 'relative.txt' })).rejects.toThrow(
      'can’t be read',
    )
  })

  it('are stored under safe names', async () => {
    expect(storedName('../../etc/passwd')).toBe('passwd')
    expect(storedName('a<b>\u0007.txt')).toBe('a_b__.txt')
    expect(storedName('..')).toBe('file')
    const long = storedName(`${'é'.repeat(300)}.jpeg`)
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200)
    expect(long.endsWith('é.jpeg')).toBe(true)
    const file = await attachments.add({ workspaceId, name: '../up.txt', data: base64('x') })
    expect(file.path.endsWith('/up.txt')).toBe(true)
  })

  it('can be discarded, and only they can', async () => {
    const file = await attachments.add({ workspaceId, name: 'a.txt', data: base64('a') })
    await expect(attachments.discard(workspaceId, '.gitignore')).rejects.toThrow('isn’t an')
    await expect(
      attachments.discard(workspaceId, '.context/attachments/assets/../../../README.md'),
    ).rejects.toThrow('isn’t an')
    await attachments.discard(workspaceId, file.path)
    expect(readdirSync(join(tree, '.context/attachments/assets'))).toEqual([])
    expect(existsSync(join(tree, 'README.md'))).toBe(true)
  })

  it('are found again to be sent, or reported missing', async () => {
    const file = await attachments.add({ workspaceId, name: 'a.txt', data: base64('abc') })
    expect(await attachments.find(workspaceId, [file.path])).toEqual([file])
    await expect(attachments.find(workspaceId, ['README.md'])).rejects.toThrow('is missing')
    await attachments.discard(workspaceId, file.path)
    await expect(attachments.find(workspaceId, [file.path])).rejects.toThrow('is missing')
  })
})

describe('files for a workspace not made yet', () => {
  it('wait as drafts, then move into it under the same paths', async () => {
    const file = await attachments.add({ workspaceId: null, name: 'a.txt', data: base64('abc') })
    expect(readFileSync(dir.path('drafts', file.path), 'utf8')).toBe('abc')
    expect(await attachments.find(null, [file.path])).toEqual([file])
    const made = dir.path('made')
    await attachments.deliver([file], made)
    expect(readFileSync(join(made, file.path), 'utf8')).toBe('abc')
    await expect(attachments.find(null, [file.path])).rejects.toThrow('is missing')
  })
})

describe('previews', () => {
  const add = (name: string) =>
    attachments.add({ workspaceId, name, data: base64('not really a picture') })

  it('show saved pictures only', async () => {
    const picture = await add('shot.PNG')
    expect(await attachments.preview(workspaceId, picture.path)).toEqual({
      type: 'image/png',
      data: base64('not really a picture'),
    })
    expect(await attachments.preview(workspaceId, (await add('a.svg')).path)).toBeNull()
    expect(await attachments.preview(workspaceId, 'README.md')).toBeNull()
  })

  it('don’t follow a link out of the folder', async () => {
    const picture = await add('shot.png')
    const secret = dir.path('secret.png')
    writeFileSync(secret, 'secret')
    rmSync(join(tree, picture.path))
    symlinkSync(secret, join(tree, picture.path))
    expect(await attachments.preview(workspaceId, picture.path)).toBeNull()
  })
})

describe('copies that will never be sent', () => {
  it('go after a week, unless a message or a message box still holds them', async () => {
    const add = (workspace: string | null, name: string) =>
      attachments.add({ workspaceId: workspace, name, data: base64(name) })
    const unsent = await add(workspaceId, 'unsent.txt')
    const sent = await add(workspaceId, 'sent.txt')
    const drafted = await add(workspaceId, 'drafted.txt')
    const forNew = await add(null, 'abandoned.txt')
    const held = new Set([sent.path])
    expect(await attachments.prune(held, [drafted.path])).toBe(0)
    const later = Date.now() + KEEP_UNSENT_MS + 1000
    expect(await attachments.prune(held, [drafted.path], later)).toBe(2)
    expect(existsSync(join(tree, unsent.path))).toBe(false)
    expect(existsSync(dir.path('drafts', forNew.path))).toBe(false)
    expect(existsSync(join(tree, sent.path))).toBe(true)
    expect(existsSync(join(tree, drafted.path))).toBe(true)
  })

  it('are never looked for through a link', async () => {
    const outside = dir.path('outside', randomUUID())
    mkdirSync(outside, { recursive: true })
    mkdirSync(join(tree, '.context/attachments'), { recursive: true })
    symlinkSync(dir.path('outside'), join(tree, '.context/attachments/assets'))
    expect(await attachments.prune(new Set(), [], Date.now() + KEEP_UNSENT_MS + 1000)).toBe(0)
    expect(existsSync(outside)).toBe(true)
  })
})
