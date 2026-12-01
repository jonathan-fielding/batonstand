import { type ChildProcess, spawn } from 'node:child_process'
import {
  type CommandInput,
  MAX_SEARCH_MATCHES,
  ProtocolError,
  type SearchMatch,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'

/** Search in files, with ripgrep: ignored files stay unsearched. */

/** The most matching lines taken from one file, so one file can't fill the results. */
const PER_FILE = 100
/** A longer line is cut around its first match. */
export const MAX_LINE_CHARS = 250
/** Kept before the first match of a cut line. */
const LEAD_CHARS = 60
const TIMEOUT_MS = 30_000

/** What ripgrep says about a match, with `--json`. */
interface RgMatch {
  type: string
  data: {
    path?: { text?: string }
    lines?: { text?: string }
    line_number?: number
    submatches?: { start: number; end: number }[]
  }
}

/** A matching line, cut to size, with where the matches fall in what's left. */
export function toMatch(
  path: string,
  line: number,
  raw: string,
  /** Where the matches are, in bytes. */
  submatches: readonly { start: number; end: number }[],
): SearchMatch {
  const full = raw.replace(/\r?\n$/, '')
  const bytes = Buffer.from(full)
  const chars = (byte: number) => bytes.subarray(0, byte).toString().length
  const found = submatches.map(({ start, end }) => [chars(start), chars(end)] as const)
  const first = found[0]?.[0] ?? 0
  // The indent says nothing here; a long line starts shortly before its first match.
  const indent = full.length - full.trimStart().length
  const from =
    full.length - indent > MAX_LINE_CHARS
      ? Math.max(Math.min(indent, first), first - LEAD_CHARS)
      : Math.min(indent, first)
  const text = full.slice(from, from + MAX_LINE_CHARS)
  const ranges = found.flatMap(([start, end]): [number, number][] => {
    const a = Math.max(start - from, 0)
    const b = Math.min(end - from, text.length)
    return b > a ? [[a, b]] : []
  })
  return { path, line, text, ranges }
}

export function createContentSearch(db: Database, rgPath = 'rg') {
  /** Each workspace's search under way; a newer one replaces it. */
  const running = new Map<string, ChildProcess>()

  return async function search({
    workspaceId,
    query,
    regex = false,
    caseSensitive = false,
    wholeWord = false,
  }: CommandInput<'files.grep'>): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace || workspace.state === 'archived') {
      throw new ProtocolError('not_found', 'The workspace has no files.')
    }
    running.get(workspaceId)?.kill()
    const child = spawn(
      rgPath,
      [
        '--json',
        // The user's own ripgrep settings would change what's found.
        '--no-config',
        '--hidden',
        '--glob=!.git',
        // A project workspace's folder isn't a checkout, so nothing there ignores its notes.
        ...(db.reads.listCheckouts(workspaceId).length > 0 ? ['--glob=!/.context'] : []),
        '--max-filesize=5M',
        `--max-count=${PER_FILE}`,
        caseSensitive ? '--case-sensitive' : '--ignore-case',
        ...(regex ? [] : ['--fixed-strings']),
        ...(wholeWord ? ['--word-regexp'] : []),
        // The query can't be taken for a flag.
        `--regexp=${query}`,
        // Given a path, it doesn't read its input instead.
        './',
      ],
      { cwd: workspace.directoryPath, stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS },
    )
    running.set(workspaceId, child)

    const matches: SearchMatch[] = []
    let truncated = false
    let errors = ''
    let pending = ''
    const take = (line: string) => {
      if (!line || truncated) return
      const { type, data } = JSON.parse(line) as RgMatch
      const path = data.path?.text
      const text = data.lines?.text
      // A name or line that isn't UTF-8 is left out.
      if (type !== 'match' || path === undefined || text === undefined) return
      if (matches.length >= MAX_SEARCH_MATCHES) {
        truncated = true
        child.kill()
        return
      }
      matches.push(
        toMatch(path.replace(/^\.\//, ''), data.line_number ?? 1, text, data.submatches ?? []),
      )
    }
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) take(line)
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (errors.length < 2000) errors += chunk
    })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', (error: NodeJS.ErrnoException) =>
        reject(
          new ProtocolError(
            'internal',
            error.code === 'ENOENT'
              ? 'Search needs ripgrep, which isn’t here.'
              : `The search couldn’t start: ${error.message}`,
          ),
        ),
      )
      child.on('close', resolve)
    })
    if (running.get(workspaceId) === child) running.delete(workspaceId)
    // 2: something went wrong. With matches, it was a file that couldn't be read.
    if (code === 2 && matches.length === 0 && errors.trim()) {
      throw new ProtocolError('invalid_input', errors.trim().slice(0, 500))
    }
    // Stopped by time, or by a newer search: what was found so far.
    if (code === null) truncated = true
    matches.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
    return { matches, truncated }
  }
}
