import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'

export interface RotatingFileOptions {
  /** Rotate once the file would grow past this. Default 5 MB. */
  maxBytes?: number
  /** Rotated files to keep (`app.1.log` … `app.N.log`). Default 3. */
  maxFiles?: number
}

/** `main.log` → `main.1.log`. */
function rotatedName(path: string, n: number): string {
  const ext = extname(path)
  return join(dirname(path), `${basename(path, ext)}.${n}${ext}`)
}

/**
 * An append-only log file that rotates by size. Writes are synchronous so the last lines before a
 * crash are on disk; each write is one small `write(2)`, which is cheap next to everything else.
 */
export class RotatingFile {
  readonly path: string
  readonly #maxBytes: number
  readonly #maxFiles: number
  #fd: number
  #size: number

  constructor(
    path: string,
    { maxBytes = 5 * 1024 * 1024, maxFiles = 3 }: RotatingFileOptions = {},
  ) {
    this.path = path
    this.#maxBytes = maxBytes
    this.#maxFiles = maxFiles
    mkdirSync(dirname(path), { recursive: true })
    this.#fd = openSync(path, 'a')
    this.#size = fstatSync(this.#fd).size
  }

  write(text: string): void {
    const bytes = Buffer.byteLength(text)
    if (this.#size > 0 && this.#size + bytes > this.#maxBytes) this.#rotate()
    writeSync(this.#fd, text)
    this.#size += bytes
  }

  close(): void {
    closeSync(this.#fd)
  }

  #rotate(): void {
    closeSync(this.#fd)
    const oldest = rotatedName(this.path, this.#maxFiles)
    if (existsSync(oldest)) rmSync(oldest)
    for (let n = this.#maxFiles - 1; n >= 1; n--) {
      const from = rotatedName(this.path, n)
      if (existsSync(from)) renameSync(from, rotatedName(this.path, n + 1))
    }
    if (this.#maxFiles > 0) renameSync(this.path, rotatedName(this.path, 1))
    else rmSync(this.path)
    this.#fd = openSync(this.path, 'a')
    this.#size = 0
  }
}
