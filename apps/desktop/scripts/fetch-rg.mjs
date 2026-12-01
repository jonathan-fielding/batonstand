#!/usr/bin/env node
/**
 * Downloads ripgrep (`rg`) for bundling: Search in files runs it. A pinned release,
 * checked against pinned SHA-256s, into resources/rg/<arch>/ (both Mac architectures;
 * packaging takes the one it builds). Does nothing when it's already there.
 *
 * To update: change VERSION and SHA256 from the release's .sha256 files.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const VERSION = '16.0.0'
/** electron-builder's arch names, to the release's file names and checksums. */
const ARCHES = {
  arm64: {
    target: 'aarch64-apple-darwin',
    sha256: '5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1',
  },
  x64: {
    target: 'x86_64-apple-darwin',
    sha256: 'aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa',
  },
}

const root = join(import.meta.dirname, '../../../resources/rg')

for (const [arch, { target, sha256 }] of Object.entries(ARCHES)) {
  const dir = join(root, arch)
  const stamp = join(dir, '.version')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === VERSION) continue

  const name = `ripgrep-${VERSION}-${target}`
  const url = `https://github.com/BurntSushi/ripgrep/releases/download/${VERSION}/${name}.tar.gz`
  console.log(`fetching ripgrep ${VERSION} for ${arch}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  const archive = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(archive).digest('hex')
  if (actual !== sha256) throw new Error(`${name}: SHA-256 ${actual}, expected ${sha256}`)

  const work = mkdtempSync(join(tmpdir(), 'baton-rg-'))
  try {
    writeFileSync(join(work, `${name}.tar.gz`), archive)
    execFileSync('tar', ['-xzf', join(work, `${name}.tar.gz`), '-C', work])
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    copyFileSync(join(work, name, 'rg'), join(dir, 'rg'))
    chmodSync(join(dir, 'rg'), 0o755)
    // ripgrep is MIT or Unlicense; its MIT licence ships beside it.
    copyFileSync(join(work, name, 'LICENSE-MIT'), join(dir, 'rg-LICENSE'))
    writeFileSync(stamp, `${VERSION}\n`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
