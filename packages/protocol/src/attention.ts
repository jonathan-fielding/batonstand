import { z } from 'zod'

/** Telling the user a chat needs them. */

/** Setting: show a macOS notification. On unless set to false. */
export const NOTIFICATIONS_SETTING = 'general.agentNotifications'
/** Setting: the sound played with it. */
export const SOUND_SETTING = 'general.completionSound'

/** The app's own sounds, and none. */
export const COMPLETION_SOUNDS = ['chime', 'knock', 'rise', 'none'] as const
export const CompletionSound = z.enum(COMPLETION_SOUNDS)
export type CompletionSound = z.infer<typeof CompletionSound>
export const DEFAULT_SOUND: CompletionSound = 'chime'
