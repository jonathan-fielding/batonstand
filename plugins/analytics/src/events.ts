import type { AppEvents } from '@batonstand/extension-api'

export type UsageName = Extract<keyof AppEvents, `usage.${string}`>

/** Every event it records. */
export const USAGE_NAMES = [
  'usage.launch',
  'usage.chat.started',
  'usage.message.sent',
  'usage.turn.finished',
  'usage.tool.used',
  'usage.approval.decided',
  'usage.workspace.changed',
  'usage.change.created',
  'usage.change.workspace',
  'usage.change.message',
  'usage.change.shipped',
  'usage.change.archived',
  'usage.pullRequest',
  'usage.ui.used',
  'usage.error',
  'usage.plugin.changed',
] as const satisfies readonly UsageName[]

/** Fails to compile if the app has an event this doesn't list. */
type Missing = Exclude<UsageName, (typeof USAGE_NAMES)[number]>
export const NONE_MISSING: Missing extends never ? true : Missing = true

export type UsageRecord = {
  [N in UsageName]: { name: N; event: AppEvents[N] }
}[UsageName]
