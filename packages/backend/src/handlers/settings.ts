import { homedir } from 'node:os'
import {
  ANTHROPIC_API_KEY_SECRET,
  CLAUDE_EXECUTABLE_SETTING,
  CLAUDE_TOOL_APPROVALS_SETTING,
  DISABLE_EXTENSIONS_SETTING,
  describeZodError,
  KEEP_AWAKE_SETTING,
  ProtocolError,
  parseClaudeExecutable,
  settingDefinition,
} from '@batonstand/protocol'
import { git } from '../git/git.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { locateClaude } from '../sessions/runners.ts'
import { claudeSignedIn } from '../system-check.ts'
import { loginShellEnv } from '../workspaces/shell-env.ts'
import type { Kit } from './shared.ts'

export function settingHandlers(kit: Kit) {
  const { db, secrets, sessions, sidebarUpdates, shellEnv, extensions, usage } = kit
  return {
    ping: ({ message }) => ({ message, receivedAt: Date.now() }),
    'settings.get': ({ key }) => {
      const setting = db.reads.getStoredSetting(key)
      return setting
        ? { value: setting.value as never, version: setting.version }
        : { value: null, version: 0 }
    },
    'settings.set': async ({ key, value }) => {
      const checked = settingDefinition(key)?.schema.safeParse(value)
      if (checked && !checked.success) {
        throw new ProtocolError('invalid_input', `${key}: ${describeZodError(checked.error)}`)
      }
      const result = await db.write('setSetting', { key, value })
      // Takes effect on a turn already running.
      if (key === KEEP_AWAKE_SETTING) sidebarUpdates?.notify()
      // Runners pick up the new permission mode before their next turn.
      if (key === CLAUDE_TOOL_APPROVALS_SETTING) sessions?.refreshRunners()
      // Not waited for: one that's slow to stop doesn't hold up the switch.
      if (key === DISABLE_EXTENSIONS_SETTING) {
        void extensions
          ?.reconcile()
          .catch((error) => console.error('[extensions] switching:', error))
      }
      return result
    },
    'secrets.set': async ({ key, value }) => {
      await secrets.set(key, value)
      if (key === ANTHROPIC_API_KEY_SECRET) sessions?.refreshRunners()
      return {}
    },
    'secrets.delete': async ({ key }) => {
      await secrets.delete(key)
      if (key === ANTHROPIC_API_KEY_SECRET) sessions?.refreshRunners()
      return {}
    },
    'system.check': async () => {
      const env = (await shellEnv?.()) ?? (await loginShellEnv())
      let path: string | null = null
      let problem: string | null = null
      try {
        path =
          locateClaude(
            env,
            parseClaudeExecutable(db.reads.getSetting(CLAUDE_EXECUTABLE_SETTING)),
          ) ?? null
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      const version = await git(homedir(), ['--version'], { timeoutMs: 10_000 })
      const signedIn = await claudeSignedIn({
        env,
        home: homedir(),
        hasSettingsKey:
          (await secrets.status(ANTHROPIC_API_KEY_SECRET).catch(() => 'unset')) === 'set',
      })
      const configured = async (key: string) => {
        const value = await git(homedir(), ['config', '--get', key], { timeoutMs: 10_000 })
        return value.ok && value.stdout.trim() ? value.stdout.trim() : null
      }
      return {
        claude: { path, signedIn, problem },
        git: {
          version: version.ok ? version.stdout.trim() : null,
          name: await configured('user.name'),
          email: await configured('user.email'),
        },
      }
    },
    'system.setGitIdentity': async ({ name, email }) => {
      for (const [key, value] of [
        ['user.name', name],
        ['user.email', email],
      ] as const) {
        const result = await git(homedir(), ['config', '--global', key, value])
        if (!result.ok) {
          throw new ProtocolError(
            'internal',
            `Couldn’t save your git ${key.slice(5)}: ${result.stderr || result.reason || 'git failed'}`,
          )
        }
      }
      return {}
    },
    'claude.defaultModel': async () => ({ model: (await sessions?.defaultModel()) ?? null }),
    'copilot.models': async ({ refresh }) =>
      (await sessions?.copilotModels(refresh)) ?? {
        models: [],
        problem: 'GitHub Copilot isn’t available.',
        executable: null,
      },
    'secrets.status': async ({ key }) => ({ status: await secrets.status(key) }),
    'usage.report': ({ surface }) => {
      usage?.uiUsed(surface)
      return {}
    },
  } satisfies Partial<CommandHandlers>
}
