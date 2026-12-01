import { type FSWatcher, watch } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { CHECKPOINT_REFS } from '../checkpoints/checkpointer.ts'
import { git } from '../git/git.ts'

/** A quiet spell this long after changes means they're worth reporting… */
const DEBOUNCE_MS = 300
/** …and while they keep coming, they're reported this often: edits show within a second. */
const MAX_WAIT_MS = 800

const isRef = (path: string) => path.startsWith('refs/') && !`${path}/`.startsWith(CHECKPOINT_REFS)

/** Whether a change to this file of a git folder can change a diff. */
const gitChange = (path: string) =>
  path === 'HEAD' || path === 'index' || path === 'packed-refs' || isRef(path)

/** Whether a change to this path of the checkout can. */
function treeChange(path: string): boolean {
  const parts = path.split('/')
  if (parts[0] === '.git') return gitChange(parts.slice(1).join('/'))
  // Dependencies are huge, noisy and ignored.
  return !parts.includes('node_modules')
}

const inside = (folder: string, path: string) => {
  const to = relative(folder, path)
  return to !== '..' && !to.startsWith(`..${sep}`)
}

/**
 * Calls `onChange` after files in a checkout change, or its commits or branches do (a commit, a
 * checkout, a fetch). Resolves once it's watching, to a function that stops it.
 */
export async function watchCheckout(
  cwd: string,
  onChange: () => void,
  {
    debounceMs = DEBOUNCE_MS,
    maxWaitMs = MAX_WAIT_MS,
    ignore,
  }: {
    debounceMs?: number
    maxWaitMs?: number
    /** Files of the checkout whose changes don't matter to the caller. */
    ignore?: (path: string) => boolean
  } = {},
): Promise<() => void> {
  const root = await realpath(cwd)
  const found = await git(root, ['rev-parse', '--absolute-git-dir', '--git-common-dir'])
  const [gitDir, common] = found.stdout.split('\n')
  if (!found.ok || !gitDir || !common) throw new Error(`${cwd} isn’t a git checkout.`)
  const commonDir = resolve(root, common)

  let timer: NodeJS.Timeout | undefined
  let since: number | undefined
  const changed = () => {
    since ??= Date.now()
    clearTimeout(timer)
    timer = setTimeout(
      () => {
        since = undefined
        onChange()
      },
      Math.max(0, Math.min(debounceMs, since + maxWaitMs - Date.now())),
    )
  }

  const watchers: FSWatcher[] = []
  const on = (folder: string, recursive: boolean, matters: (path: string) => boolean) => {
    try {
      const watcher = watch(folder, { recursive }, (_event, name) => {
        if (name === null || matters(name.toString().split(sep).join('/'))) changed()
      })
      // The folder going away (an archive) ends the watching; nothing to report.
      watcher.on('error', () => watcher.close())
      watchers.push(watcher)
    } catch (error) {
      console.error(`[diff] couldn’t watch ${folder}:`, error)
    }
  }
  on(root, true, (path) => treeChange(path) && !ignore?.(path))
  // A worktree's git folders are elsewhere: its own, and the repository's with the branches.
  if (!inside(root, gitDir)) on(gitDir, false, gitChange)
  if (!inside(root, commonDir)) {
    if (commonDir !== gitDir) on(commonDir, false, (path) => path === 'packed-refs')
    on(join(commonDir, 'refs'), true, (path) => isRef(`refs/${path}`))
  }

  return () => {
    clearTimeout(timer)
    for (const watcher of watchers) watcher.close()
  }
}
