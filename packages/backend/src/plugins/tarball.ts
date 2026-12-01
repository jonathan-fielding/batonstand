import { gunzipSync } from 'node:zlib'
import { refused } from './refused.ts'

/**
 * Reads an npm package's tarball (a gzipped tar) into memory. Only plain files come out: a
 * package with links or devices, or a path leading outside it, is refused whole.
 */

export const MAX_TARBALL_BYTES = 20 * 1024 * 1024
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024
export const MAX_FILES = 2000
const BLOCK = 512

export interface PackageFile {
  /** Within the package: `themes/dark.json`. */
  path: string
  data: Buffer
}

const text = (header: Buffer, at: number, length: number) => {
  const field = header.subarray(at, at + length)
  const end = field.indexOf(0)
  return field.toString('utf8', 0, end === -1 ? field.length : end)
}

/** The `path` record of a PAX extended header, if it has one. */
function paxPath(data: Buffer): string | undefined {
  // Records are `<length> <key>=<value>\n`, the length counting the whole record.
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at)
    const length = Number(data.toString('latin1', at, space))
    if (space === -1 || !Number.isInteger(length) || length <= 0) break
    const record = data.toString('utf8', space + 1, at + length - 1)
    if (record.startsWith('path=')) return record.slice('path='.length)
    at += length
  }
  return undefined
}

/** A file's path within the package: without the folder the tarball wraps everything in. */
function inside(path: string): string {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.')
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0') ||
    parts.includes('..') ||
    parts.length < 2
  ) {
    throw refused(`The package has a file at an unsafe path: ${JSON.stringify(path)}`)
  }
  return parts.slice(1).join('/')
}

export function readTarball(compressed: Buffer): PackageFile[] {
  let tar: Buffer
  try {
    tar = gunzipSync(compressed, { maxOutputLength: MAX_UNPACKED_BYTES })
  } catch (error) {
    throw refused(
      (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
        ? 'The package is too large.'
        : 'The package isn’t a gzipped tarball.',
    )
  }
  const files: PackageFile[] = []
  // The Mac's file names ignore case: two files must differ by more than that.
  const seen = new Set<string>()
  let longPath: string | undefined
  for (let at = 0; at + BLOCK <= tar.length; ) {
    const header = tar.subarray(at, at + BLOCK)
    if (header.every((byte) => byte === 0)) break
    // The checksum is of the header, its own field read as spaces.
    let sum = 0
    for (let n = 0; n < BLOCK; n++) sum += n >= 148 && n < 156 ? 32 : (header[n] ?? 0)
    const size = Number.parseInt(text(header, 124, 12).trim() || '0', 8)
    if (sum !== Number.parseInt(text(header, 148, 8).trim(), 8) || !Number.isInteger(size)) {
      throw refused('The package’s tarball is damaged.')
    }
    const start = at + BLOCK
    if (size < 0 || start + size > tar.length) throw refused('The package’s tarball is cut short.')
    const data = tar.subarray(start, start + size)
    at = start + Math.ceil(size / BLOCK) * BLOCK

    const type = String.fromCharCode(header[156] ?? 0)
    // Headers about the next entry: a long path.
    if (type === 'x') {
      longPath = paxPath(data) ?? longPath
      continue
    }
    if (type === 'L') {
      longPath = text(data, 0, data.length)
      continue
    }
    if (type === 'g') continue
    const prefix = text(header, 257, 5) === 'ustar' ? text(header, 345, 155) : ''
    const name = text(header, 0, 100)
    const path = longPath ?? (prefix ? `${prefix}/${name}` : name)
    longPath = undefined
    // A folder: made as its files need it.
    if (type === '5') continue
    if (type !== '0' && type !== '\0') {
      throw refused(`The package has something that isn’t a plain file: ${JSON.stringify(path)}`)
    }
    const file = inside(path)
    const key = file.normalize('NFC').toLowerCase()
    if (seen.has(key)) throw refused(`The package has two files called ${JSON.stringify(file)}.`)
    seen.add(key)
    if (files.push({ path: file, data }) > MAX_FILES)
      throw refused('The package has too many files.')
  }
  return files
}
