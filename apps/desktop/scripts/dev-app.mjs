// `pnpm dev`: runs electron-vite with an Electron.app copy named Batonstand.
//
// macOS takes the menu-bar name and Dock icon from the app bundle, and the Dock's name from the
// bundle's folder name, so the stock Electron.app shows up as "Electron" whatever the app sets at
// runtime. This makes a copy, node_modules/.dev-app/Batonstand.app, with Batonstand's name
// and icon, and points electron-vite at it (ELECTRON_EXEC_PATH). The copy is remade when Electron
// or the icon changes. Packaged builds get their name and icon from electron-builder instead.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = 'Batonstand'
const root = dirname(dirname(fileURLToPath(import.meta.url)))

function devApp() {
  const require = createRequire(import.meta.url)
  const stock = join(dirname(require('electron')), '..', '..')
  const icns = join(root, 'build', 'icon.icns')
  const dir = join(root, 'node_modules', '.dev-app')
  const app = join(dir, `${NAME}.app`)
  const stampFile = join(dir, 'stamp')
  const stamp = JSON.stringify({
    electron: require('electron/package.json').version,
    icon: statSync(icns).mtimeMs,
  })
  const executable = join(app, 'Contents', 'MacOS', 'Electron')
  if (
    existsSync(executable) &&
    existsSync(stampFile) &&
    readFileSync(stampFile, 'utf8') === stamp
  ) {
    return executable
  }

  rmSync(dir, { recursive: true, force: true })
  execFileSync('mkdir', ['-p', dir])
  // -c clones on APFS: no extra disk space, and quick.
  execFileSync('cp', ['-Rc', stock, app])
  const plist = join(app, 'Contents', 'Info.plist')
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
    execFileSync('plutil', ['-replace', key, '-string', NAME, plist])
  }
  const iconFile = execFileSync('plutil', ['-extract', 'CFBundleIconFile', 'raw', plist])
  execFileSync('cp', [icns, join(app, 'Contents', 'Resources', iconFile.toString().trim())])
  // Changing Info.plist breaks the bundle's signature: sign the copy again, ad hoc.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' })
  writeFileSync(stampFile, stamp)
  console.log(`dev app: ${app}`)
  return executable
}

const env = { ...process.env }
if (process.platform === 'darwin') env.ELECTRON_EXEC_PATH = devApp()

const child = spawn('electron-vite', ['dev', ...process.argv.slice(2)], { stdio: 'inherit', env })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
