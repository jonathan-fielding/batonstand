// Checks the DMG and zip that `pnpm package` (or package:release) made, from the user's side:
// each is opened the way a user would get the app, then the app inside is checked.
// Usage: node scripts/verify-package.mjs [--arch arm64|x64] [--release]
//   --release also requires a Developer ID signature that Gatekeeper accepts, and a stapled
//   notarisation ticket.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkFuses } from './fuses.mjs'

const { values } = parseArgs({
  options: {
    arch: { type: 'string', default: process.arch },
    release: { type: 'boolean', default: false },
  },
})
const arch = values.arch
const releaseDir = join(import.meta.dirname, '..', 'release')
const { version, productName } = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
)
const lipoArch = arch === 'arm64' ? 'arm64' : 'x86_64'

const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
let failures = 0
const check = (label, fn) => {
  try {
    const detail = fn()
    console.log(`ok    ${label}${detail ? `: ${detail}` : ''}`)
  } catch (error) {
    failures += 1
    console.log(
      `FAIL  ${label}: ${error instanceof Error ? (error.stderr || error.message).toString().trim() : error}`,
    )
  }
}

async function verifyApp(appPath, from) {
  console.log(`\n${from}: ${appPath}`)
  const { ok, lines } = await checkFuses(appPath)
  check('fuses', () => {
    if (!ok) throw new Error(lines.filter((l) => l.startsWith('FAIL')).join('; '))
  })
  check('code signature', () => {
    run('codesign', ['--verify', '--deep', '--strict', appPath])
  })
  check(`main executable is ${lipoArch}`, () => {
    const archs = run('lipo', ['-archs', join(appPath, 'Contents/MacOS', productName)]).trim()
    if (archs !== lipoArch) throw new Error(`is ${archs}`)
    return archs
  })
  check(`better-sqlite3 has a ${lipoArch} binary outside app.asar`, () => {
    const node = join(
      appPath,
      'Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds',
      `darwin-${arch}.node`,
    )
    if (!existsSync(node)) throw new Error(`${node} is missing`)
    const archs = run('lipo', ['-archs', node]).trim()
    if (!archs.split(' ').includes(lipoArch)) throw new Error(`is ${archs}`)
  })
  check(`node-pty has ${lipoArch} binaries outside app.asar, and a runnable spawn-helper`, () => {
    const folder = join(
      appPath,
      'Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds',
      `darwin-${arch}`,
    )
    for (const name of ['pty.node', 'spawn-helper']) {
      const file = join(folder, name)
      if (!existsSync(file)) throw new Error(`${file} is missing`)
      const archs = run('lipo', ['-archs', file]).trim()
      if (!archs.split(' ').includes(lipoArch)) throw new Error(`${name} is ${archs}`)
      run('codesign', ['--verify', '--strict', file])
    }
    if ((statSync(join(folder, 'spawn-helper')).mode & 0o111) === 0) {
      throw new Error('spawn-helper isn’t executable')
    }
  })
  check(`rg is bundled, ${lipoArch} and signed`, () => {
    const rg = join(appPath, 'Contents/Resources/bin/rg')
    if (!existsSync(rg)) throw new Error(`${rg} is missing`)
    const archs = run('lipo', ['-archs', rg]).trim()
    if (archs !== lipoArch) throw new Error(`is ${archs}`)
    run('codesign', ['--verify', '--strict', rg])
  })
  check('the built-in themes are bundled', () => {
    for (const name of ['default', 'catppuccin', 'gruvbox', 'nord', 'tokyo-night']) {
      for (const file of ['package.json', 'LICENSE']) {
        const path = join(appPath, 'Contents/Resources/themes', name, file)
        if (!existsSync(path)) throw new Error(`${path} is missing`)
      }
    }
  })
  if (values.release) {
    check(
      'Gatekeeper accepts it (spctl --assess)',
      () =>
        run('spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath]).trim() ||
        'accepted',
    )
    check('notarisation ticket stapled', () => {
      run('xcrun', ['stapler', 'validate', appPath])
    })
  }
}

const dmg = join(releaseDir, `${productName}-${version}-${arch}.dmg`)
const zip = join(releaseDir, `${productName}-${version}-${arch}.zip`)
for (const file of [dmg, zip])
  check(`artifact ${file.split('/').at(-1)}`, () => {
    if (!existsSync(file)) throw new Error('not found; run `pnpm package` first')
  })

const work = mkdtempSync(join(tmpdir(), 'baton-verify-'))
try {
  if (existsSync(dmg)) {
    const mount = join(work, 'dmg')
    run('hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-mountpoint', mount])
    try {
      if (values.release) {
        check('DMG is signed and notarised', () => {
          run('xcrun', ['stapler', 'validate', dmg])
        })
      }
      await verifyApp(join(mount, `${productName}.app`), 'DMG')
      check('DMG has an Applications link', () => {
        if (!readdirSync(mount).includes('Applications')) throw new Error('missing')
      })
    } finally {
      run('hdiutil', ['detach', mount, '-quiet'])
    }
  }
  if (existsSync(zip)) {
    const unzipped = join(work, 'zip')
    // ditto keeps the symlinks and attributes a signed app bundle needs.
    run('ditto', ['-x', '-k', zip, unzipped])
    await verifyApp(join(unzipped, `${productName}.app`), 'zip')
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
