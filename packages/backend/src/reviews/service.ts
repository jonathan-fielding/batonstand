import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  bodyParts,
  type DiffSide,
  type LineRange,
  type MessageAttachment,
  ProtocolError,
  type ReviewThread,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { comparedAt } from '../diff/compared.ts'
import { MAX_PATCH_BYTES, readBlobLines, splitLines } from '../git/diff.ts'
import { checkoutsOf } from '../workspaces/checkouts.ts'
import { type Anchor, placeAnchor, takeAnchor } from './anchor.ts'
import { type AttachedThread, reviewDocument } from './attachment.ts'

/** Review comments on a workspace's diff, and sending them to its agent. */
export interface ReviewService {
  list(workspaceId: string, compared: { base: string; tree: string }): Promise<ReviewThread[]>
  add(request: {
    workspaceId: string
    base: string
    tree: string
    path: string
    oldPath?: string
    side: DiffSide
    startLine: number
    endLine: number
    body: string
    /** The agent's comments are marked as such, and count as already given to it. */
    author?: 'user' | 'agent'
  }): Promise<string>
  reply(threadId: string, body: string): Promise<void>
  edit(commentId: string, body: string): Promise<void>
  delete(commentId: string): Promise<void>
  resolve(threadId: string, resolved: boolean): Promise<void>
  /** Puts a comment's suggestion into the file, then resolves its thread. */
  applySuggestion(
    commentId: string,
    index: number,
    /** Throws if the workspace's files mustn't change now. */
    allowed: (workspaceId: string) => void,
  ): Promise<void>
  /**
   * Writes these threads to a file in the workspace for the agent to read. `sent` records that
   * they were delivered: call it once the message carrying them is accepted.
   */
  attach(
    workspaceId: string,
    threadIds: readonly string[],
  ): Promise<{ attachment: MessageAttachment; sent: () => Promise<void> }>
}

type Row = NonNullable<ReturnType<Database['reads']['getReviewComment']>>

export const ATTACHMENTS_DIR = '.context/attachments/comments'

const readFileLines = (path: string) => readFile(path, 'utf8').then(splitLines, () => undefined)

/**
 * Replaces the commented lines, wherever they are in the file now, keeping its line endings.
 * Refuses a link or anything outside the workspace, a file that isn't text, and lines that
 * have changed since the comment.
 */
async function replaceLines(root: string, anchor: Anchor & { path: string }, lines: string[]) {
  const refuse = (why: string) => new ProtocolError('invalid_input', why)
  const folder = await realpath(root)
  const file = join(folder, anchor.path)
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile() || (await realpath(file)) !== file) {
    throw refuse(`${anchor.path} isn’t a file in the workspace any more.`)
  }
  if (info.size > MAX_PATCH_BYTES) throw refuse(`${anchor.path} is too large to change here.`)
  const bytes = await readFile(file)
  const text = bytes.toString('utf8')
  if (!Buffer.from(text).equals(bytes)) throw refuse(`${anchor.path} isn’t a text file.`)
  const before = splitLines(text)
  const place = placeAnchor(before, anchor)
  if (!place) throw refuse('Those lines have changed since the comment was written.')
  const ended = text.endsWith('\n')
  const crlf = text.includes('\r\n')
  const last = place.endLine === before.length && !ended
  const added = lines.map((line, i) =>
    crlf && !(last && i === lines.length - 1) ? `${line}\r` : line,
  )
  const after = [...before.slice(0, place.startLine - 1), ...added, ...before.slice(place.endLine)]
  await writeFile(file, after.join('\n') + (ended && after.length > 0 ? '\n' : ''))
}

export function createReviewService(db: Database): ReviewService {
  const workspaceFor = (id: string) => {
    const workspace = db.reads.getWorkspace(id)
    if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    return workspace
  }
  const comment = (id: string) => {
    const row = db.reads.getReviewComment(id)
    if (!row) throw new ProtocolError('not_found', 'That comment no longer exists.')
    return row
  }
  const thread = (id: string) => {
    const row = comment(id)
    if (row.parentId) throw new ProtocolError('invalid_input', 'That comment is a reply.')
    return row
  }
  /** Threads as rows: each first comment with its replies, oldest first. */
  const threadRows = (workspaceId: string) => {
    const rows = db.reads.listReviewComments(workspaceId)
    return rows
      .filter((row) => !row.parentId)
      .map((first) => ({ first, rows: [first, ...rows.filter((r) => r.parentId === first.id)] }))
  }

  return {
    async list(workspaceId, compared) {
      const checkouts = checkoutsOf(db, workspaceFor(workspaceId))
      // Each file is read once, however many comments it has.
      const files = new Map<string, Promise<string[] | undefined>>()
      const linesOf = (side: DiffSide, path: string) => {
        const key = `${side}:${path}`
        const read = async () => {
          const found = comparedAt(checkouts, compared, path)
          const revision = side === 'new' ? found.tree : found.base
          return readBlobLines(found.checkout.path, revision, found.path)
        }
        const lines = files.get(key) ?? read()
        files.set(key, lines)
        return lines
      }
      return Promise.all(
        threadRows(workspaceId).map(async ({ first, rows }) => ({
          id: first.id,
          path: first.path,
          side: first.side,
          startLine: first.startLine,
          endLine: first.endLine,
          code: first.code,
          location: placeAnchor(await linesOf(first.side, first.path), first) ?? null,
          resolved: first.resolvedAt !== null,
          comments: rows.map(({ id, body, createdAt, sentAt, author }) => ({
            id,
            body,
            createdAt,
            sent: sentAt !== null,
            author,
          })),
        })),
      )
    },

    async add({ workspaceId, base, tree, path, oldPath, side, body, author = 'user', ...range }) {
      const checkouts = checkoutsOf(db, workspaceFor(workspaceId))
      // Read from the trees the user was looking at: the file may have moved on since.
      const found = comparedAt(checkouts, { base, tree }, path)
      const lines = await readBlobLines(
        found.checkout.path,
        side === 'new' ? found.tree : found.base,
        side === 'old' && oldPath !== undefined ? found.pathOf(oldPath) : found.path,
      )
      const anchor: Anchor | undefined = lines && takeAnchor(lines, range as LineRange)
      if (!anchor) throw new ProtocolError('invalid_input', 'Those lines aren’t in the file.')
      const row = await db.write('addReviewComment', {
        workspaceId,
        // A comment on removed lines of a renamed file belongs to its old name.
        path: side === 'old' ? (oldPath ?? path) : path,
        side,
        body,
        startLine: anchor.startLine,
        endLine: anchor.endLine,
        code: [...anchor.code],
        contextBefore: [...anchor.contextBefore],
        contextAfter: [...anchor.contextAfter],
        author,
        // The agent knows what it wrote.
        ...(author === 'agent' && { sentAt: Date.now() }),
      })
      return row.id
    },

    async reply(threadId, body) {
      const { id, resolvedAt, sentAt, createdAt, updatedAt, author, ...place } = thread(threadId)
      await db.write('addReviewComment', { ...place, parentId: id, body })
    },

    async edit(commentId, body) {
      comment(commentId)
      await db.write('updateReviewComment', { id: commentId, body, sentAt: null })
    },

    async delete(commentId) {
      await db.write('deleteReviewComment', { id: commentId })
    },

    async resolve(threadId, resolved) {
      thread(threadId)
      await db.write('updateReviewComment', {
        id: threadId,
        resolvedAt: resolved ? Date.now() : null,
      })
    },

    async applySuggestion(commentId, index, allowed) {
      const row = comment(commentId)
      const first = row.parentId ? thread(row.parentId) : row
      const { directoryPath, state } = workspaceFor(first.workspaceId)
      if (state === 'archived' || state === 'initializing') {
        throw new ProtocolError('invalid_input', 'The workspace’s files aren’t there to change.')
      }
      allowed(first.workspaceId)
      if (first.side === 'old') {
        throw new ProtocolError('invalid_input', 'Removed lines can’t be changed.')
      }
      const suggestion = bodyParts(row.body).filter((part) => part.kind === 'suggestion')[index]
      if (!suggestion) {
        throw new ProtocolError('not_found', 'The comment no longer has that suggestion.')
      }
      await replaceLines(directoryPath, first, suggestion.lines)
      await db.write('updateReviewComment', { id: first.id, resolvedAt: Date.now() })
    },

    async attach(workspaceId, threadIds) {
      const { directoryPath, state } = workspaceFor(workspaceId)
      // Writing there would bring the folder back.
      if (state === 'archived') {
        throw new ProtocolError('invalid_input', 'Unarchive the workspace first.')
      }
      const wanted = new Set(threadIds)
      const found = threadRows(workspaceId).filter(({ first }) => wanted.has(first.id))
      if (found.length === 0 || found.length !== wanted.size) {
        throw new ProtocolError('not_found', 'Some of those comments no longer exist.')
      }
      found.sort(
        (a, b) => a.first.path.localeCompare(b.first.path) || a.first.startLine - b.first.startLine,
      )
      const attached: AttachedThread[] = await Promise.all(
        found.map(async ({ first, rows }) => {
          // Where they are in the files now; removed lines keep their old numbers.
          const now =
            first.side === 'new'
              ? placeAnchor(await readFileLines(join(directoryPath, first.path)), first)
              : first
          return {
            path: first.path,
            side: first.side,
            startLine: now?.startLine ?? first.startLine,
            endLine: now?.endLine ?? first.endLine,
            outdated: !now,
            code: first.code,
            comments: rows.map((row: Row) => ({ body: row.body, author: row.author })),
          }
        }),
      )
      const at = Date.now()
      const stamp = new Date(at).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
      const path = `${ATTACHMENTS_DIR}/review-${stamp}-${randomUUID().slice(0, 8)}.md`
      await mkdir(join(directoryPath, ATTACHMENTS_DIR), { recursive: true })
      await writeFile(join(directoryPath, path), reviewDocument(attached), { flag: 'wx' })
      const ids = found.flatMap(({ rows }) => rows.map((row) => row.id))
      return {
        attachment: { kind: 'review', path, threads: found.length },
        sent: async () => {
          await db.write('markReviewCommentsSent', { ids, at })
        },
      }
    },
  }
}
