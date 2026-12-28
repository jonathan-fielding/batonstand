import { readdir, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import {
  type CommandOutput,
  type FileEntry,
  MAX_FOLDER_ENTRIES,
  ProtocolError,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { git } from '../git/git.ts'
import { insideWorkspace } from './inside.ts'

/** Git's own, a folder in a clone and a file in a worktree: not part of the work. */
const HIDDEN = new Set(['.git'])

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** The paths git ignores among these; folders end with `/`. */
async function ignoredAmong(root: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const found = await git(root, ['check-ignore', '-z', '--stdin'], {
    input: `${paths.join('\0')}\0`,
    raw: true,
  })
  // 1: none are. Beyond a link git won't say, and nothing is marked.
  return new Set(found.ok ? found.stdout.split('\0') : [])
}

/**
 * One folder of a workspace for the file tree: everything on disk there, folders first, with
 * what git ignores marked.
 */
export function createFileLister(db: Database) {
  return async function list(
    workspaceId: string,
    path: string,
  ): Promise<CommandOutput<'files.list'>> {
    const { real, workspace } = await insideWorkspace(db, workspaceId, path)
    const found = await readdir(real, { withFileTypes: true }).catch((error) => {
      throw new ProtocolError(
        'invalid_input',
        error.code === 'ENOTDIR' ? `${path} isn’t a folder.` : `${path} can’t be read.`,
      )
    })
    const entries = await Promise.all(
      found
        .filter((entry) => !HIDDEN.has(entry.name))
        .map(async (entry) => {
          // A link is what it leads to; one to nowhere is a file.
          const folder = entry.isSymbolicLink()
            ? await stat(join(real, entry.name))
                .then((target) => target.isDirectory())
                .catch(() => false)
            : entry.isDirectory()
          return { name: entry.name, folder, link: entry.isSymbolicLink() }
        }),
    )
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || byName.compare(a.name, b.name))
    const shown = entries.slice(0, MAX_FOLDER_ENTRIES).map((entry) => ({
      ...entry,
      path: path ? `${path.split(sep).join('/')}/${entry.name}` : entry.name,
    }))
    // To git a link is a file; asking about one as a folder makes it refuse the whole question.
    const asGit = (entry: (typeof shown)[number]) =>
      entry.folder && !entry.link ? `${entry.path}/` : entry.path
    const ignored = await ignoredAmong(workspace.directoryPath, shown.map(asGit))
    return {
      entries: shown.map(
        (entry): FileEntry => ({
          name: entry.name,
          path: entry.path,
          kind: entry.folder ? 'folder' : 'file',
          ignored: ignored.has(asGit(entry)),
        }),
      ),
      truncated: entries.length > shown.length,
    }
  }
}
