import {
  ENVIRONMENT_SETTING,
  parseEnvironmentVariables,
  repoEnvironmentSetting,
} from '@batonstand/protocol'
import type { Database } from './db/index.ts'
import type { Env } from './workspaces/shell-env.ts'

/**
 * The variables Settings → Environment gives a repository's processes: everyone's, then the
 * repository's own, which win. Read each time a process starts, so changes reach the next one.
 */
export function environmentFor(db: Database, repoId: string): Env {
  return {
    ...parseEnvironmentVariables(db.reads.getSetting(ENVIRONMENT_SETTING)?.value),
    ...parseEnvironmentVariables(db.reads.getSetting(repoEnvironmentSetting(repoId))?.value),
  }
}
