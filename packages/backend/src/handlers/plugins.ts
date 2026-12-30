import type { CommandHandlers } from '../rpc-server.ts'
import { type Kit, requireExtensions, requireMcp, requirePlugins } from './shared.ts'

export function pluginHandlers(kit: Kit) {
  const { mcp, plugins, extensions, safeMode, themes } = kit
  return {
    'plugins.list': async () => ({ ...(await requirePlugins(plugins).list()), safeMode }),
    'plugins.search': ({ query }) => requirePlugins(plugins).search(query),
    'plugins.image': ({ name, version }) => requirePlugins(plugins).image(name, version),
    'plugins.prepare': ({ name, version }) => requirePlugins(plugins).prepare(name, version),
    'plugins.prepareFolder': ({ path }) => requirePlugins(plugins).prepareFolder(path),
    'plugins.confirm': async ({ token }) => {
      await requirePlugins(plugins).confirm(token)
      return {}
    },
    'plugins.cancel': async ({ token }) => {
      await requirePlugins(plugins).cancel(token)
      return {}
    },
    'plugins.setEnabled': async ({ name, enabled }) => {
      await requirePlugins(plugins).setEnabled(name, enabled)
      return {}
    },
    'plugins.remove': async ({ name }) => {
      await requirePlugins(plugins).remove(name)
      // What it stored goes with it.
      await extensions?.forget(name)
      return {}
    },
    'plugins.checkUpdates': () => requirePlugins(plugins).checkUpdates(),
    'extensions.list': () => requireExtensions(extensions).list(),
    'extensions.openPage': async ({ name, page }) => {
      await requireExtensions(extensions).openPage(name, page)
      return {}
    },
    'extensions.runCommand': async ({ name, command }) => {
      await requireExtensions(extensions).runCommand(name, command)
      return {}
    },
    'extensions.pageRequest': async ({ name, page, message }) => ({
      reply: (await requireExtensions(extensions).pageRequest(name, page, message)) as never,
    }),
    'extensions.setSetting': async ({ name, key, value }) => {
      await requireExtensions(extensions).setSetting(name, key, value)
      return {}
    },
    'extensions.forgetAddress': async ({ name, address }) => {
      await requireExtensions(extensions).forgetAddress(name, address)
      return {}
    },
    'extensions.restart': async ({ name }) => {
      await requireExtensions(extensions).restart(name)
      return {}
    },
    'extensions.board': ({ name, page }) => requireExtensions(extensions).board(name, page),
    'extensions.moveCard': async ({ name, page, cardId, columnId }) => {
      await requireExtensions(extensions).moveCard(name, page, cardId, columnId)
      return {}
    },
    'extensions.cardDetails': async ({ name, page, cardId }) => ({
      details: await requireExtensions(extensions).cardDetails(name, page, cardId),
    }),
    'extensions.cardAction': async ({ name, page, cardId, actionId }) => {
      await requireExtensions(extensions).cardAction(name, page, cardId, actionId)
      return {}
    },
    'extensions.laneAction': async ({ name, page, laneId, actionId }) => {
      await requireExtensions(extensions).laneAction(name, page, laneId, actionId)
      return {}
    },
    'extensions.setBoardOption': async ({ name, page, optionId, value }) => {
      await requireExtensions(extensions).setBoardOption(name, page, optionId, value)
      return {}
    },
    'extensions.openBoardSettings': async ({ name, page }) => {
      await requireExtensions(extensions).openBoardSettings(name, page)
      return {}
    },
    'extensions.answerStart': ({ id, answer }) => {
      requireExtensions(extensions).answerStart(id, answer)
      return {}
    },
    'extensions.answerDialog': ({ id, values }) => {
      requireExtensions(extensions).answerDialog(id, values)
      return {}
    },
    'extensions.searchDialog': async ({ id, field, query }) => ({
      options: await requireExtensions(extensions).searchDialog(id, field, query),
    }),
    // The composer asks on every keystroke: without extensions, nothing is found.
    'extensions.searchMentions': async ({ query, repositoryId }) =>
      extensions ? await extensions.searchMentions(query, repositoryId) : { results: [] },
    'themes.list': () => themes.list(),
    'themes.syntax': ({ id }) => themes.syntax(id),
    'mcp.list': () => ({ servers: requireMcp(mcp).list() }),
    'mcp.save': async (input) => ({ server: await requireMcp(mcp).save(input) }),
    'mcp.setEnabled': async ({ id, enabled }) => {
      await requireMcp(mcp).setEnabled(id, enabled)
      return {}
    },
    'mcp.setUsageLogging': async ({ id, usageLogging }) => {
      await requireMcp(mcp).setUsageLogging(id, usageLogging)
      return {}
    },
    'mcp.delete': async ({ id }) => {
      await requireMcp(mcp).remove(id)
      return {}
    },
    'mcp.check': async () => ({ statuses: await requireMcp(mcp).check() }),
    'mcp.signOut': async ({ id }) => {
      await requireMcp(mcp).signOut(id)
      return {}
    },
  } satisfies Partial<CommandHandlers>
}
