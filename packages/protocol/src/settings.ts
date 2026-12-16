import { z } from 'zod'
import {
  CLAUDE_EXECUTABLE_SETTING,
  parseScrollback,
  TERMINAL_SCROLLBACK_SETTING,
} from './advanced.ts'
import { CLAUDE_TOOL_APPROVALS_SETTING, GENERAL_PROMPT_SETTING } from './approvals.ts'
import {
  ARTIFACTS_ENABLED_SETTING,
  ARTIFACTS_TAB_SETTING,
  DISABLED_TEMPLATES_SETTING,
} from './artifacts.ts'
import {
  CompletionSound,
  DEFAULT_SOUND,
  NOTIFICATIONS_SETTING,
  SOUND_SETTING,
} from './attention.ts'
import { AGENT_PREVIEW_SETTING } from './browser-tools.ts'
import { AGENT_CONTROL_SETTING } from './control-tools.ts'
import {
  ENVIRONMENT_SETTING,
  EnvironmentVariables,
  parseEnvironmentVariables,
} from './environment.ts'
import { DISABLE_EXTENSIONS_SETTING, EXTENSION_PLAN_SETTING } from './extensions.ts'
import {
  ARCHIVE_ON_MERGE_SETTING,
  AUTO_RENAME_SETTING,
  BRANCH_PREFIX_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_SETTING,
  DELETE_BRANCH_SETTING,
} from './git-settings.ts'
import {
  GITHUB_APP_SLUG_SETTING,
  GITHUB_CLIENT_ID_SETTING,
  GITHUB_SOURCE_SETTING,
  GitHubSource,
  MergeMethod,
} from './github.ts'
import { INTRO_DONE_SETTING } from './intro.ts'
import {
  AGENT_TYPES,
  CLAUDE_DEFAULT_MODEL_SETTING,
  COPILOT_HIDDEN_MODELS_SETTING,
  EFFORT_LEVELS,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  NEW_CHAT_PLAN_SETTING,
} from './models.ts'
import { OPEN_IN_SETTING } from './open-in.ts'
import { NPM_REGISTRY_SETTING, REQUIRE_PROVENANCE_SETTING } from './plugins.ts'
import { KEEP_AWAKE_SETTING } from './power.ts'
import { EXPAND_TOOL_CALLS_SETTING, FOLLOW_UP_MODES, FOLLOW_UP_SETTING } from './queue.ts'
import { REVIEW_MODEL_SETTING, REVIEW_PREFERENCES_SETTING } from './review.ts'
import { REWIND_RESETS_FILES_SETTING } from './rewind.ts'
import { DIFF_COMMENTS_TOOL_SETTING } from './session-tools.ts'
import { KEYBOARD_SHORTCUTS_SETTING, readOverrides, ShortcutOverrides } from './shortcuts.ts'
import {
  APPEARANCE_MODE_SETTING,
  AppearanceMode,
  DARK_THEME_SETTING,
  LIGHT_THEME_SETTING,
} from './themes.ts'
import {
  AUTO_DOWNLOAD_SETTING,
  SKIPPED_VERSION_SETTING,
  UPDATE_CHANNEL_SETTING,
  UPDATE_CHECKS_SETTING,
  UpdateChannel,
} from './updates.ts'

/** How the sidebar lists workspaces: by repository, or in the user's own groups. */
export const SIDEBAR_LAYOUT_SETTING = 'sidebar.layout'
export const SidebarLayout = z.enum(['workspaces', 'groups'])
export type SidebarLayout = z.infer<typeof SidebarLayout>

interface SettingDefinition<T> {
  /** What may be stored. */
  schema: z.ZodType<T>
  /** The value to use for what is stored, which may be nothing or something older. */
  read(stored: unknown): T
}

/** A setting that's `fallback` unless what's stored is one of its values. */
function setting<T>(schema: z.ZodType<T>, fallback: T): SettingDefinition<T> {
  return {
    schema,
    read: (stored) => {
      const parsed = schema.safeParse(stored)
      return parsed.success ? parsed.data : fallback
    },
  }
}

const flag = (fallback: boolean) => setting(z.boolean(), fallback)
/** Free text, empty when unset. */
const text = setting(z.string(), '')

const environment: SettingDefinition<EnvironmentVariables> = {
  schema: EnvironmentVariables,
  read: parseEnvironmentVariables,
}
const mergeMethod = setting<MergeMethod | null>(MergeMethod.nullable(), null)

/**
 * Every setting: what can be stored under its key, and what it is when it isn't. A new setting
 * goes here, so it's checked when written and typed when read.
 */
export const SETTING_DEFINITIONS = {
  [AGENT_CONTROL_SETTING]: flag(false),
  [AGENT_PREVIEW_SETTING]: flag(true),
  [APPEARANCE_MODE_SETTING]: setting<AppearanceMode>(AppearanceMode, 'system'),
  [ARCHIVE_ON_MERGE_SETTING]: flag(false),
  [ARTIFACTS_ENABLED_SETTING]: flag(true),
  [ARTIFACTS_TAB_SETTING]: flag(true),
  [AUTO_DOWNLOAD_SETTING]: flag(true),
  [AUTO_RENAME_SETTING]: flag(true),
  [BRANCH_PREFIX_SETTING]: text,
  [BRANCH_RENAME_PROMPT_SETTING]: text,
  [BRANCH_TEMPLATE_SETTING]: text,
  [CLAUDE_DEFAULT_MODEL_SETTING]: text,
  [CLAUDE_EXECUTABLE_SETTING]: text,
  [CLAUDE_TOOL_APPROVALS_SETTING]: flag(false),
  [COPILOT_HIDDEN_MODELS_SETTING]: {
    schema: z.array(z.string()),
    read: (stored: unknown): string[] =>
      Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [],
  },
  [DARK_THEME_SETTING]: text,
  [DELETE_BRANCH_SETTING]: flag(false),
  [DIFF_COMMENTS_TOOL_SETTING]: flag(true),
  [DISABLE_EXTENSIONS_SETTING]: flag(false),
  [DISABLED_TEMPLATES_SETTING]: {
    schema: z.array(z.string()),
    read: (stored: unknown): string[] =>
      Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [],
  },
  [ENVIRONMENT_SETTING]: environment,
  [EXPAND_TOOL_CALLS_SETTING]: flag(false),
  [EXTENSION_PLAN_SETTING]: flag(true),
  [FOLLOW_UP_SETTING]: setting<(typeof FOLLOW_UP_MODES)[number]>(z.enum(FOLLOW_UP_MODES), 'queue'),
  [GENERAL_PROMPT_SETTING]: text,
  [GITHUB_APP_SLUG_SETTING]: text,
  [GITHUB_CLIENT_ID_SETTING]: text,
  [GITHUB_SOURCE_SETTING]: setting<GitHubSource>(GitHubSource, 'app'),
  [INTRO_DONE_SETTING]: flag(false),
  [KEEP_AWAKE_SETTING]: flag(false),
  [KEYBOARD_SHORTCUTS_SETTING]: {
    schema: ShortcutOverrides,
    read: readOverrides,
  },
  [LIGHT_THEME_SETTING]: text,
  [NEW_CHAT_AGENT_SETTING]: setting<(typeof AGENT_TYPES)[number]>(z.enum(AGENT_TYPES), 'claude'),
  [NEW_CHAT_PLAN_SETTING]: flag(false),
  [NEW_CHAT_EFFORT_SETTING]: setting<(typeof EFFORT_LEVELS)[number] | ''>(
    z.enum([...EFFORT_LEVELS, '']),
    '',
  ),
  [NEW_CHAT_MODEL_SETTING]: text,
  [NOTIFICATIONS_SETTING]: flag(true),
  [NPM_REGISTRY_SETTING]: text,
  [OPEN_IN_SETTING]: text,
  [REQUIRE_PROVENANCE_SETTING]: flag(false),
  [REVIEW_MODEL_SETTING]: text,
  [REVIEW_PREFERENCES_SETTING]: text,
  [REWIND_RESETS_FILES_SETTING]: flag(true),
  [SIDEBAR_LAYOUT_SETTING]: setting<SidebarLayout>(SidebarLayout, 'workspaces'),
  [SKIPPED_VERSION_SETTING]: setting<string | null>(z.string().max(100).nullable(), null),
  [SOUND_SETTING]: setting<CompletionSound>(CompletionSound, DEFAULT_SOUND),
  [TERMINAL_SCROLLBACK_SETTING]: { schema: z.number(), read: parseScrollback },
  [UPDATE_CHANNEL_SETTING]: setting<UpdateChannel>(UpdateChannel, 'stable'),
  [UPDATE_CHECKS_SETTING]: flag(true),
}

type Definitions = typeof SETTING_DEFINITIONS
type EnvironmentKey = `${typeof ENVIRONMENT_SETTING}.${string}`
type MergeMethodKey = `github.mergeMethod.${string}`

/** A key the app knows: a setting's own, or one kept per repository. */
export type SettingKey = keyof Definitions | EnvironmentKey | MergeMethodKey

export type SettingType<K extends SettingKey> = K extends keyof Definitions
  ? ReturnType<Definitions[K]['read']>
  : K extends EnvironmentKey
    ? EnvironmentVariables
    : MergeMethod | null

/** The keys of the settings whose value is exactly `T`. */
export type SettingKeyOf<T> = {
  [K in keyof Definitions]: [SettingType<K>, T] extends [T, SettingType<K>] ? K : never
}[keyof Definitions]

/** What's known about a key; undefined when it isn't one of the app's settings. */
export function settingDefinition(key: string): SettingDefinition<unknown> | undefined {
  if (Object.hasOwn(SETTING_DEFINITIONS, key)) {
    return SETTING_DEFINITIONS[key as keyof Definitions] as SettingDefinition<unknown>
  }
  if (key.startsWith(`${ENVIRONMENT_SETTING}.`)) return environment
  if (key.startsWith('github.mergeMethod.')) return mergeMethod
  return undefined
}

/** A setting's value from what is stored under its key (null or undefined: nothing is). */
export function readSetting<K extends SettingKey>(key: K, stored: unknown): SettingType<K> {
  return settingDefinition(key)?.read(stored) as SettingType<K>
}
