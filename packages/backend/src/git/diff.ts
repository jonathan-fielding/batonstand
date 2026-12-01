import type { CheckpointFileChange, DiffHunk, FileDiff } from '@batonstand/protocol'
import { git } from './git.ts'

/** Comparing two trees of a repository: which files differ, and how. */

/** A diff of more text than this, or more lines, isn't shown. */
export const MAX_PATCH_BYTES = 5 * 1024 * 1024
export const MAX_PATCH_LINES = 50_000

const TIMEOUT_MS = 60_000

export interface TreeChange extends CheckpointFileChange {
  /** The new content's mode and object id (all zeros once deleted). */
  version: string
}

/** The repository's own diff settings mustn't change what comes out. */
const PLAIN = ['--find-renames', '--no-ext-diff', '--no-textconv']

async function run(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, ['-c', 'core.quotePath=false', ...args], {
    raw: true,
    timeoutMs: TIMEOUT_MS,
  })
  if (!result.ok) {
    throw new Error(`git ${args[0]} failed: ${result.stderr || `exit code ${result.code}`}`)
  }
  return result.stdout
}

/** `--raw -z`: `:<modes and ids> <status>`, then the path; renames carry two. */
function parseRaw(output: string) {
  const fields = output.split('\0')
  const files: { status: string; path: string; oldPath?: string; version: string }[] = []
  for (let i = 0; i + 1 < fields.length; ) {
    const [, newMode, , newId, status = ''] = (fields[i++] as string).split(' ')
    const letter = status[0] as string
    const version = `${newMode}:${newId}`
    if (letter === 'R' || letter === 'C') {
      const oldPath = fields[i++] as string
      files.push({ status: letter, oldPath, path: fields[i++] as string, version })
    } else files.push({ status: letter, path: fields[i++] as string, version })
  }
  return files
}

function parseCounts(output: string) {
  const fields = output.split('\0')
  const counts = new Map<string, { added: string; removed: string }>()
  for (let i = 0; i < fields.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i] as string)
    if (!match) continue
    const [, added, removed, name] = match as unknown as [string, string, string, string]
    // A rename's line ends at the tab; the old and new paths follow.
    if (!name) i += 2
    counts.set(name || (fields[i] as string), { added, removed })
  }
  return counts
}

/** What differs between two trees, file by file. */
export async function diffTrees(cwd: string, from: string, to: string): Promise<TreeChange[]> {
  const diff = (format: string[]) =>
    run(cwd, ['diff-tree', '-r', '-z', ...PLAIN, ...format, from, to])
  const [raw, numbers] = await Promise.all([diff(['--raw', '--no-abbrev']), diff(['--numstat'])])
  const counts = parseCounts(numbers)
  return parseRaw(raw).map(({ status, path, oldPath, version }) => {
    const count = counts.get(path)
    const isBinary = count?.added === '-'
    return {
      path,
      status,
      linesAdded: isBinary ? 0 : Number(count?.added ?? 0),
      linesRemoved: isBinary ? 0 : Number(count?.removed ?? 0),
      isBinary,
      version,
      ...(oldPath !== undefined && { oldPath }),
    }
  })
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

/** The hunks of `git diff`'s patch output. A changed type gives two patches: both are kept. */
export function parsePatch(patch: string): FileDiff {
  const hunks: DiffHunk[] = []
  let hunk: DiffHunk | undefined
  let oldLeft = 0
  let newLeft = 0
  let lines = 0
  // Split on \n only: a \r belongs to its line.
  for (const line of patch.split('\n')) {
    if (hunk && (oldLeft > 0 || newLeft > 0 || line.startsWith('\\'))) {
      const sign = line[0]
      if (sign !== '+' && sign !== '\\') oldLeft--
      if (sign !== '-' && sign !== '\\') newLeft--
      // `diff.suppressBlankEmpty` leaves out an empty context line's space.
      hunk.lines.push(line || ' ')
      if (++lines > MAX_PATCH_LINES) return { kind: 'too_large' }
      continue
    }
    const match = HUNK.exec(line)
    if (match) {
      oldLeft = Number(match[2] ?? 1)
      newLeft = Number(match[4] ?? 1)
      hunk = {
        oldStart: Number(match[1]),
        oldLines: oldLeft,
        newStart: Number(match[3]),
        newLines: newLeft,
        section: match[5] ?? '',
        lines: [],
      }
      hunks.push(hunk)
    } else if (line.startsWith('Binary files ')) return { kind: 'binary' }
  }
  return { kind: 'text', hunks }
}

/** A file's text as lines, as a diff numbers them: a final newline ends the last one. */
export function splitLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** A file's lines in a commit or tree; undefined if it isn't there or is too big to show. */
export async function readBlobLines(
  cwd: string,
  revision: string,
  path: string,
): Promise<string[] | undefined> {
  const object = `${revision}:${path}`
  const size = await git(cwd, ['cat-file', '-s', object])
  if (!size.ok || Number(size.stdout) > MAX_PATCH_BYTES) return undefined
  const result = await git(cwd, ['cat-file', 'blob', object], { raw: true })
  return result.ok ? splitLines(result.stdout) : undefined
}

/** One file's changes between two trees, with three lines of context. */
export async function diffFile(
  cwd: string,
  from: string,
  to: string,
  { path, oldPath }: { path: string; oldPath?: string },
): Promise<FileDiff> {
  const result = await git(
    cwd,
    [
      '-c',
      'core.quotePath=false',
      '--literal-pathspecs',
      'diff',
      ...PLAIN,
      '--no-color',
      '--unified=3',
      '--inter-hunk-context=0',
      '--ignore-submodules=none',
      '--submodule=short',
      from,
      to,
      '--',
      ...(oldPath ? [oldPath] : []),
      path,
    ],
    { raw: true, timeoutMs: TIMEOUT_MS },
  )
  if (!result.ok) throw new Error(`git diff failed: ${result.stderr}`)
  if (Buffer.byteLength(result.stdout) > MAX_PATCH_BYTES) return { kind: 'too_large' }
  return parsePatch(result.stdout)
}
