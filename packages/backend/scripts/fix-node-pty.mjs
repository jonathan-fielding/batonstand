// node-pty 1.1.0 is published with its macOS `spawn-helper` binaries not executable, so every
// pty.spawn fails with "posix_spawnp failed". Runs after install; remove once we're on a node-pty
// release that ships them as 0755 (the 1.2.0 betas do).
import { chmodSync, existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
for (const arch of ['arm64', 'x64']) {
  const helper = join(root, 'prebuilds', `darwin-${arch}`, 'spawn-helper')
  if (existsSync(helper) && (statSync(helper).mode & 0o111) === 0) {
    chmodSync(helper, 0o755)
    console.log(`made ${helper} executable`)
  }
}
