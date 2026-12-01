#!/usr/bin/env node
/**
 * Downloads GitHub's `gh` for bundling: agents run `gh pr create` with no other
 * setup. A pinned release, checked against pinned SHA-256s, into resources/gh/<arch>/ (both Mac
 * architectures; packaging takes the one it builds). Does nothing when it's already there.
 *
 * To update: change VERSION and SHA256 from the release's gh_<version>_checksums.txt.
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

const VERSION = '2.106.0'
/** electron-builder's arch names, to the release's file names and checksums. */
const ARCHES = {
  arm64: {
    file: `gh_${VERSION}_macOS_arm64.zip`,
    sha256: '22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6',
  },
  x64: {
    file: `gh_${VERSION}_macOS_amd64.zip`,
    sha256: 'f43a04a5ffe0717e2e39d7591cbc50db24c6c38d09d0ea4998be27cd197758e3',
  },
}

const root = join(import.meta.dirname, '../../../resources/gh')

for (const [arch, { file, sha256 }] of Object.entries(ARCHES)) {
  const dir = join(root, arch)
  const stamp = join(dir, '.version')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === VERSION) continue

  const url = `https://github.com/cli/cli/releases/download/v${VERSION}/${file}`
  console.log(`fetching gh ${VERSION} for ${arch}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  const zip = Buffer.from(await response.arrayBuffer())
  const actual = createHash('sha256').update(zip).digest('hex')
  if (actual !== sha256) throw new Error(`${file}: SHA-256 ${actual}, expected ${sha256}`)

  const work = mkdtempSync(join(tmpdir(), 'baton-gh-'))
  try {
    writeFileSync(join(work, file), zip)
    execFileSync('ditto', ['-x', '-k', join(work, file), work])
    const unpacked = join(work, file.replace(/\.zip$/, ''))
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    copyFileSync(join(unpacked, 'bin/gh'), join(dir, 'gh'))
    chmodSync(join(dir, 'gh'), 0o755)
    // gh is MIT licensed; its licence ships beside it.
    copyFileSync(join(unpacked, 'LICENSE'), join(dir, 'gh-LICENSE'))
    writeFileSync(stamp, `${VERSION}\n`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
