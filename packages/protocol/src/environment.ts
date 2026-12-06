import { z } from 'zod'

/**
 * Setting ("Environment"): variables passed to agents, terminals and scripts, as an object of
 * names to values. A repository's own are stored under `repoEnvironmentSetting(repoId)` and win.
 */
export const ENVIRONMENT_SETTING = 'environment.variables'

/** The environment variables' keys: everyone's, and each repository's own. */
export type EnvironmentSettingKey =
  | typeof ENVIRONMENT_SETTING
  | `${typeof ENVIRONMENT_SETTING}.${string}`

export const repoEnvironmentSetting = (repoId: string): EnvironmentSettingKey =>
  `${ENVIRONMENT_SETTING}.${repoId}`

export const EnvironmentVariables = z.record(z.string(), z.string())
export type EnvironmentVariables = z.infer<typeof EnvironmentVariables>

/** Names the app sets for each workspace, so a variable can't take them over. */
const RESERVED_PREFIX = 'BATONSTAND_'

/** The longest value kept. */
export const MAX_VARIABLE_LENGTH = 32 * 1024

/** Why `name` can't be a variable's name, or undefined when it can. */
export function problemWithVariableName(name: string): string | undefined {
  if (name === '') return 'Give the variable a name.'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return 'Use letters, digits and “_”, and don’t start with a digit.'
  }
  if (name.startsWith(RESERVED_PREFIX)) {
    return `Names starting with ${RESERVED_PREFIX} are set by Batonstand.`
  }
  return undefined
}

/** Why `value` can't be a variable's value, or undefined when it can. */
export function problemWithVariableValue(value: string): string | undefined {
  if (value.includes('\0')) return 'A value can’t contain a null character.'
  if (value.length > MAX_VARIABLE_LENGTH) return 'That value is too long.'
  return undefined
}

/** The variables a stored setting holds; anything unusable in it is left out. */
export function parseEnvironmentVariables(stored: unknown): EnvironmentVariables {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' &&
        !problemWithVariableName(entry[0]) &&
        !problemWithVariableValue(entry[1]),
    ),
  )
}
