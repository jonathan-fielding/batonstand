import type { Extension, ExtensionContext } from '@batonstand/extension-api'
import { createBoard } from './board.ts'
import { createConnection } from './connection.ts'
import { createMentions } from './mentions.ts'
import { registerTools } from './tools.ts'
import { createWork } from './work.ts'

/**
 * Jira for Batonstand: a board of its tickets, tickets handed to Claude in a
 * workspace of their own and moved along as the work goes, tickets mentioned in messages, and
 * tools for agents to read and comment on them. Nothing is asked of Jira until you or an agent
 * use it, or a pull request of such a workspace changes.
 */

let close: (() => void) | undefined

export const activate: Extension['activate'] = (ctx: ExtensionContext) => {
  const connection = createConnection(ctx)
  const work = createWork(ctx, connection)
  const board = createBoard(ctx, connection, work)
  close = board.close
  connection.onChange(board.refresh)
  work.onChange(board.refresh)

  ctx.boards.registerProvider('jira.board', board.provider)
  ctx.mentions.registerProvider('jira.issue', createMentions(connection))
  registerTools(ctx.agentTools, connection)
  ctx.events.on('pullRequest.opened', (event) => work.pullRequest('opened', event))
  ctx.events.on('pullRequest.merged', (event) => work.pullRequest('merged', event))
  // Where the app has changes, a ticket moves with its change, not one workspace.
  if (ctx.changes) {
    ctx.events.on('change.pullRequests', (event) => work.changePullRequests(event))
    ctx.events.on('change.workspace.added', (event) => work.workspaceAdded(event))
  }

  ctx.commands.register('jira.connect', () => connection.connect())
  ctx.commands.register('jira.chooseBoard', () => connection.chooseBoard())
  ctx.commands.register('jira.removeBoard', () => connection.removeBoard())
  ctx.commands.register('jira.disconnect', () => connection.disconnect())
  ctx.commands.register('jira.import', async () => {
    if (!(await connection.setUp())) return
    await ctx.ui.openPage('jira.board')
    board.refresh()
  })
}

export const deactivate: Extension['deactivate'] = () => close?.()
