import { z } from 'zod'

/** Look for new versions of the app (on unless turned off). */
export const UPDATE_CHECKS_SETTING = 'updates.check'
/** Download a new version as soon as it's found (on unless turned off). */
export const AUTO_DOWNLOAD_SETTING = 'updates.autoDownload'
/** `stable`, or `beta` for pre-releases too. */
export const UPDATE_CHANNEL_SETTING = 'updates.channel'
/** A version the user chose to skip: it's not offered again unless they check by hand. */
export const SKIPPED_VERSION_SETTING = 'updates.skippedVersion'

export const UpdateChannel = z.enum(['stable', 'beta'])
export type UpdateChannel = z.infer<typeof UpdateChannel>

/** The update settings, as the window gives them to main. */
export const UpdatePreferences = z.object({
  checks: z.boolean(),
  autoDownload: z.boolean(),
  channel: UpdateChannel,
  skipped: z.string().max(100).nullable(),
})
export type UpdatePreferences = z.infer<typeof UpdatePreferences>

/** A newer version than the one running. */
export const UpdateRelease = z.object({
  version: z.string(),
  /** The release notes, Markdown. */
  notes: z.string(),
  /** The release's page on GitHub, for downloading it by hand. */
  url: z.string(),
  prerelease: z.boolean(),
})
export type UpdateRelease = z.infer<typeof UpdateRelease>

/**
 * What the updater is doing. `manual` is set when the user asked (Check for Updates…), so even
 * "you're up to date" is worth saying.
 */
export const UpdateStatus = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('unavailable'),
    /** Why this copy of the app can't update itself. */
    reason: z.string(),
    manual: z.boolean(),
  }),
  z.object({ state: z.literal('idle'), checkedAt: z.number().nullable() }),
  z.object({ state: z.literal('checking'), manual: z.boolean() }),
  z.object({ state: z.literal('up-to-date'), checkedAt: z.number(), manual: z.boolean() }),
  /** Found, waiting for the user to download it (automatic downloads are off). */
  z.object({ state: z.literal('available'), release: UpdateRelease }),
  z.object({
    state: z.literal('downloading'),
    release: UpdateRelease,
    /** 0 to 1. */
    progress: z.number(),
  }),
  /** Downloaded and checked: it's installed when the app restarts or quits. */
  z.object({ state: z.literal('ready'), release: UpdateRelease }),
  z.object({
    state: z.literal('failed'),
    message: z.string(),
    /** When a download failed: the release, to download by hand. */
    release: UpdateRelease.nullable(),
    manual: z.boolean(),
  }),
])
export type UpdateStatus = z.infer<typeof UpdateStatus>
