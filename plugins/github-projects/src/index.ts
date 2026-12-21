import type { Extension, ExtensionContext } from '@batonstand/extension-api'
import { createBoard } from './board.ts'
import { createConnection } from './connection.ts'
import { createMentions } from './mentions.ts'
import { createStatuses } from './statuses.ts'
import { registerTools } from './tools.ts'
import { createWork } from './work.ts'

/**
 * GitHub Projects for Batonstand: a board of a project's items, issues handed to Claude in a
 * workspace of their own and moved along the project as the work goes, issues mentioned in
 * messages, and tools for agents to read and comment on them. Nothing is asked of GitHub until
 * you or an agent use it, or a pull request of such a workspace changes.
 */

let close: (() => void) | undefined

export const activate: Extension['activate'] = (ctx: ExtensionContext) => {
  const connection = createConnection(ctx)
  const statuses = createStatuses(ctx)
  const work = createWork(ctx, connection, statuses)
  const board = createBoard(ctx, connection, work, statuses)
  close = board.close
  connection.onChange(board.refresh)
  work.onChange(board.refresh)

  ctx.boards.registerProvider('github.project', board.provider)
  ctx.mentions.registerProvider('github.issue', createMentions(connection))
  registerTools(ctx.agentTools, connection)
  ctx.events.on('pullRequest.opened', (event) => work.pullRequest('opened', event))
  ctx.events.on('pullRequest.merged', (event) => work.pullRequest('merged', event))
  // Where the app has changes, an item moves with its change, not one workspace.
  if (ctx.changes) {
    ctx.events.on('change.pullRequests', (event) => work.changePullRequests(event))
    ctx.events.on('change.workspace.added', (event) => work.workspaceAdded(event))
  }

  ctx.commands.register('github.connect', () => connection.connect())
  ctx.commands.register('github.chooseProject', () => connection.chooseProject())
  ctx.commands.register('github.removeProject', () => connection.removeProject())
  ctx.commands.register('github.disconnect', () => connection.disconnect())
  ctx.commands.register('github.chooseStatuses', async () => {
    if (!(await connection.setUp())) return
    const current = await connection.current()
    if (current && (await statuses.ask(await current.github.project(current.project.id)))) {
      board.refresh()
    }
  })
  ctx.commands.register('github.newIssue', async () => {
    if (!(await connection.setUp())) return
    await ctx.ui.openPage('github.project')
    await board.newIssue()
  })
  ctx.commands.register('github.open', async () => {
    if (!(await connection.setUp())) return
    await ctx.ui.openPage('github.project')
    board.refresh()
  })
}

export const deactivate: Extension['deactivate'] = () => close?.()
