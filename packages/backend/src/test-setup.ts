import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/** The search tests run the ripgrep the app bundles: fetched once, if it isn't there. */
export default function setup() {
  const script = join(import.meta.dirname, '../../../apps/desktop/scripts/fetch-rg.mjs')
  execFileSync(process.execPath, [script], { stdio: 'inherit' })
}
