import type { ExtensionContext, Json } from '@batonstand/extension-api'
import { USAGE_NAMES, type UsageRecord } from './events.ts'
import { createStore, type Store } from './store.ts'

/**
 * Records how Batonstand is used, from what the app says, in a database of its own, and shows
 * it on a page. It has no network access and asks for none.
 */

export const PAGE = 'analytics.dashboard'
const PAUSED = 'paused'
const HOUR_MS = 60 * 60 * 1000
const WINDOWS = [7, 30, 90]

let purging: ReturnType<typeof setInterval> | undefined

export async function activate(ctx: ExtensionContext): Promise<void> {
  await ctx.storage.createTable('raw')
  await ctx.storage.createTable('daily')
  const store: Store = createStore(await ctx.storage.sqlite())
  let paused = (await ctx.storage.kv.get<boolean>(PAUSED)) === true

  const rawDays = () => {
    const days = Number(ctx.settings.get('rawDays') ?? 30)
    return Number.isFinite(days) ? Math.min(365, Math.max(1, Math.round(days))) : 30
  }
  const purge = () => store.purge(Date.now(), rawDays())
  purge()
  purging = setInterval(purge, HOUR_MS)
  purging.unref?.()
  ctx.settings.onDidChange(purge)

  for (const name of USAGE_NAMES) {
    ctx.events.on(name, (event) => {
      if (!paused) store.record({ name, event } as UsageRecord, Date.now())
    })
  }

  async function setPaused(next: boolean) {
    await ctx.storage.kv.set(PAUSED, next)
    paused = next
  }

  async function deleteAll(): Promise<boolean> {
    const sure = await ctx.ui.showDialog({
      title: 'Delete all usage data?',
      message: 'Everything recorded so far is deleted. This can’t be undone.',
      confirmLabel: 'Delete',
    })
    if (!sure) return false
    store.clear()
    return true
  }

  ctx.commands.register('analytics.pause', async () => {
    await setPaused(!paused)
    await ctx.ui.toast(paused ? 'Recording is paused.' : 'Recording has resumed.')
  })
  ctx.commands.register('analytics.delete', async () => {
    if (await deleteAll()) await ctx.ui.toast('Usage data deleted.', { tone: 'success' })
  })

  ctx.pages.register(PAGE, async (message) => {
    const asked = (message ?? {}) as { type?: Json; days?: Json; paused?: Json }
    if (asked.type === 'setPaused') await setPaused(asked.paused === true)
    if (asked.type === 'delete') await deleteAll()
    const days = WINDOWS.find((one) => one === asked.days) ?? 30
    return { paused, days, ...store.summary(Date.now(), days) } as unknown as Json
  })
}

export function deactivate(): void {
  clearInterval(purging)
}
