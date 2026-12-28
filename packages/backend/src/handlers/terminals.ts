import type { CommandHandlers } from '../rpc-server.ts'
import { type Kit, requireSignInCommand, requireSpotlight, requireTerminals } from './shared.ts'

export function terminalHandlers(kit: Kit) {
  const { terminals, signInCommand, spotlight } = kit
  return {
    'runs.start': async ({ workspaceId, actionId, cols, rows }) => ({
      terminal: await requireTerminals(terminals).start(workspaceId, actionId, { cols, rows }),
    }),
    'runs.stop': async ({ terminalId }) => {
      await requireTerminals(terminals).stop(terminalId)
      return {}
    },
    'spotlight.start': async ({ workspaceId }) => {
      await requireSpotlight(spotlight).start(workspaceId)
      return {}
    },
    'spotlight.stop': async ({ repoId, leave }) => {
      await requireSpotlight(spotlight).stop(repoId, { leave })
      return {}
    },
    'terminals.create': async ({ workspaceId, cols, rows }) => ({
      terminal: await requireTerminals(terminals).create(workspaceId, { cols, rows }),
    }),
    'terminals.signIn': async ({ workspaceId, cols, rows }) => {
      const command = await requireSignInCommand(signInCommand)()
      const service = requireTerminals(terminals)
      const terminal = await service.create(workspaceId, { cols, rows })
      // Typed ahead: the shell reads it once it has started.
      service.write(terminal.id, `${command}\r`)
      return { terminal }
    },
    'terminals.ports': async ({ workspaceId }) => ({
      ports: await requireTerminals(terminals).ports(workspaceId),
    }),
    'terminals.close': async ({ id }) => {
      await requireTerminals(terminals).close(id)
      return {}
    },
    'terminals.write': ({ id, data }) => {
      requireTerminals(terminals).write(id, data)
      return {}
    },
    'terminals.resize': ({ id, cols, rows }) => {
      requireTerminals(terminals).resize(id, { cols, rows })
      return {}
    },
  } satisfies Partial<CommandHandlers>
}
