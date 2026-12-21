import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import {
  type FileAttachment,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_DATA_BYTES,
  MAX_PREVIEW_BYTES,
  ProtocolError,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'

/** Null: the drafts for a workspace that isn't made yet. */
type Where = string | null

type PreviewType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

const PREVIEW_TYPES: Record<string, PreviewType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/** Saved files nothing refers to are kept this long, in case something still will. */
export const KEEP_UNSENT_MS = 7 * 24 * 60 * 60_000

/** Files attached to messages, kept in the workspace where its agent can read them. */
export interface AttachmentService {
  add(
    request: { workspaceId: Where } & ({ path: string } | { name: string; data: string }),
  ): Promise<FileAttachment>
  /** Deletes a saved file that won't be sent after all. */
  discard(workspaceId: Where, path: string): Promise<void>
  /** The saved files at these paths, to send with a message. */
  find(workspaceId: Where, paths: readonly string[]): Promise<FileAttachment[]>
  /** Moves draft files into a new workspace's folder, under the same paths. */
  /** Copies saved files into a new workspace; `keep` leaves them for others, `discard` after. */
  deliver(
    files: readonly FileAttachment[],
    folder: string,
    options?: { keep?: boolean },
  ): Promise<void>
  /** Deletes saved files that were kept for several workspaces once all have them. */
  dropKept(files: readonly FileAttachment[]): Promise<void>
  preview(workspaceId: Where, path: string): Promise<{ type: PreviewType; data: string } | null>
  /**
   * Deletes old saved files that no message holds and that aren't in `keep`. `held` lists the
   * paths messages hold. Returns how many went.
   */
  prune(held: ReadonlySet<string>, keep: readonly string[], now?: number): Promise<number>
}

export const ASSETS_DIR = '.context/attachments/assets'

/** `.context/attachments/assets/<id>/<name>`, and nothing that climbs out of it. */
const SAVED = new RegExp(`^${ASSETS_DIR.replaceAll('.', '\\.')}/([0-9a-f-]{36})/([^/]+)$`)

const UUID = /^[0-9a-f-]{36}$/

/** The longest stored file name, in bytes (macOS allows 255). */
const MAX_NAME_BYTES = 200

/** A name safe to store: no folders, control characters or angle brackets. */
export function storedName(name: string): string {
  const clean = (name.split(/[/\\]/).pop() ?? '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they're what's replaced
    .replace(/[\u0000-\u001f\u007f<>]/g, '_')
    .trim()
  if (clean === '' || clean === '.' || clean === '..') return 'file'
  const dot = clean.lastIndexOf('.')
  // Shortened from the middle of the end, so the extension stays.
  const extension = dot > 0 ? [...clean.slice(dot)].slice(0, 20).join('') : ''
  const stem = [...(dot > 0 ? clean.slice(0, dot) : clean)]
  while (Buffer.byteLength(stem.join('') + extension) > MAX_NAME_BYTES) stem.pop()
  return stem.join('') + extension
}

export function createAttachmentService(db: Database, draftsDir?: string): AttachmentService {
  const drafts = () => {
    if (!draftsDir) throw new ProtocolError('internal', 'No drafts folder is configured.')
    return draftsDir
  }

  const folderOf = (workspaceId: Where) => {
    if (workspaceId === null) return drafts()
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    if (workspace.state === 'initializing' || workspace.state === 'archived') {
      throw new ProtocolError('invalid_input', 'The workspace isn’t ready for files yet.')
    }
    return workspace.directoryPath
  }

  /** A new folder for one file. `.context` stays out of git even if it was deleted. */
  const newFolder = async (root: string) => {
    const relative = `${ASSETS_DIR}/${randomUUID()}`
    await mkdir(join(root, relative), { recursive: true })
    await writeFile(join(root, '.context/.gitignore'), '*\n', { flag: 'wx' }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    return relative
  }

  return {
    async add({ workspaceId, ...source }) {
      const root = folderOf(workspaceId)
      if ('data' in source) {
        const bytes = Buffer.from(source.data, 'base64')
        if (bytes.length > MAX_ATTACHMENT_DATA_BYTES) {
          throw new ProtocolError('invalid_input', 'That’s too large to attach.')
        }
        const name = storedName(source.name)
        const path = `${await newFolder(root)}/${name}`
        await writeFile(join(root, path), bytes, { flag: 'wx' })
        return { kind: 'file', path, name, size: bytes.length }
      }
      const from = source.path
      const info = isAbsolute(from) ? await stat(from).catch(() => undefined) : undefined
      if (!info) throw new ProtocolError('not_found', `“${basename(from)}” can’t be read.`)
      if (!info.isFile()) {
        throw new ProtocolError(
          'invalid_input',
          `“${basename(from)}” isn’t a file. To point Claude at a folder, mention it with @.`,
        )
      }
      if (info.size > MAX_ATTACHMENT_BYTES) {
        throw new ProtocolError(
          'invalid_input',
          `“${basename(from)}” is too large to attach (over ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB).`,
        )
      }
      const name = storedName(basename(from))
      const path = `${await newFolder(root)}/${name}`
      // A clone where the disk allows it, so large files copy at once.
      await copyFile(from, join(root, path), constants.COPYFILE_FICLONE)
      return { kind: 'file', path, name, size: info.size }
    },

    async discard(workspaceId, path) {
      const root = folderOf(workspaceId)
      const id = SAVED.exec(path)?.[1]
      if (!id) throw new ProtocolError('invalid_input', 'That isn’t an attachment.')
      await rm(join(root, ASSETS_DIR, id), { recursive: true, force: true })
    },

    async deliver(files, folder, { keep = false } = {}) {
      for (const { path } of files) {
        const id = SAVED.exec(path)?.[1]
        if (!id) continue
        const from = join(drafts(), ASSETS_DIR, id)
        // Copied, not renamed: the workspaces folder may be on another disk.
        await cp(from, join(folder, ASSETS_DIR, id), { recursive: true })
        if (!keep) await rm(from, { recursive: true, force: true })
      }
    },

    async dropKept(files) {
      for (const { path } of files) {
        const id = SAVED.exec(path)?.[1]
        if (id) await rm(join(drafts(), ASSETS_DIR, id), { recursive: true, force: true })
      }
    },

    async preview(workspaceId, path) {
      const name = SAVED.exec(path)?.[2]
      const type = name && PREVIEW_TYPES[extname(name).toLowerCase()]
      if (!type) return null
      // The agent can write here: a link must not lead the preview out of the folder.
      const root = await realpath(folderOf(workspaceId)).catch(() => undefined)
      const file = root && (await realpath(join(root, path)).catch(() => undefined))
      if (!file || file !== join(root, path)) return null
      const info = await stat(file)
      if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) return null
      return { type, data: (await readFile(file)).toString('base64') }
    },

    async prune(held, keep, now = Date.now()) {
      const wanted = new Set(
        [...held, ...keep].map((path) => SAVED.exec(path)?.[1]).filter(Boolean),
      )
      const folders = [
        ...db.reads.listWorkspaces().map((workspace) => workspace.directoryPath),
        ...(draftsDir ? [draftsDir] : []),
      ]
      let removed = 0
      for (const folder of folders) {
        const root = await realpath(folder).catch(() => undefined)
        if (!root) continue
        const assets = join(root, ASSETS_DIR)
        // A folder reached through a link isn't ours to delete from.
        if ((await realpath(assets).catch(() => undefined)) !== assets) continue
        for (const entry of await readdir(assets, { withFileTypes: true })) {
          if (!entry.isDirectory() || !UUID.test(entry.name) || wanted.has(entry.name)) continue
          const path = join(assets, entry.name)
          if (now - (await stat(path)).mtimeMs < KEEP_UNSENT_MS) continue
          await rm(path, { recursive: true, force: true })
          removed++
        }
      }
      return removed
    },

    async find(workspaceId, paths) {
      const root = folderOf(workspaceId)
      return Promise.all(
        paths.map(async (path) => {
          const name = SAVED.exec(path)?.[2]
          const info = name ? await stat(join(root, path)).catch(() => undefined) : undefined
          if (!name || !info?.isFile()) {
            throw new ProtocolError('not_found', 'An attached file is missing. Attach it again.')
          }
          return { kind: 'file' as const, path, name, size: info.size }
        }),
      )
    },
  }
}
