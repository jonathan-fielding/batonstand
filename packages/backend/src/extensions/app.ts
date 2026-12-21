import { randomUUID } from 'node:crypto'
import {
  EXTENSION_PLAN_SETTING,
  type ExtensionWorkspace,
  ProtocolError,
  type Workspace,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { git } from '../git/git.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import type { SessionService } from '../sessions/service.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { shownName } from '../workspaces/names.ts'
import type { Env } from '../workspaces/shell-env.ts'
import { type ContextFile, writeContextFile } from './context-files.ts'
import { offIn, offInWorkspace } from './enabled.ts'

/**
 * What extensions may do to the app: the same commands and services the app's
 * windows and the agents' control tools use. Whether one may is decided before this, except
 * for the repositories the user turned it off in, which are left out here and left alone.
 */

/** How long a file waits for a workspace's folder to be made. */
const SETUP_WAIT_MS = 60_000

export interface NewWorkspace {
  repositoryId: string
  name?: string
  branch?: string
  baseBranch?: string
  firstSession: { message: string; model?: string; title?: string }
  files: ContextFile[]
}

export interface ExtensionAppContext {
  db: Database
  commands: CommandHandlers
  sessions: SessionService
  paths: WorkspacePaths
  shellEnv?: () => Promise<Env>
}

const extensionWorkspace = (workspace: Workspace): ExtensionWorkspace => ({
  id: workspace.id,
  name: shownName(workspace),
  repositoryId: workspace.repoId,
  branch: workspace.branch || null,
  targetBranch: workspace.targetBranch,
  path: workspace.directoryPath,
  state: workspace.state,
  status: workspace.status,
  sessionIds: workspace.sessionIds,
  createdAt: workspace.createdAt,
  lastActivityAt: workspace.lastActivityAt,
})

export function createExtensionApp({
  db,
  commands,
  sessions,
  paths,
  shellEnv,
}: ExtensionAppContext) {
  /**
   * An extension may pass on words someone else wrote, such as a ticket's, so unless the user
   * turned that off the agent plans for each of its messages and waits for approval.
   */
  const planning = () => db.reads.getSetting(EXTENSION_PLAN_SETTING)

  const turnedOff = (sender: string) =>
    new ProtocolError('invalid_input', `${sender} is turned off in that repository.`)

  /** Refuses a workspace of a repository the sender is turned off in. */
  function mayTouch(sender: string, workspaceId: string): void {
    if (offInWorkspace(db, sender, workspaceId)) throw turnedOff(sender)
  }

  /** Every workspace it may see, archived ones too if asked for. */
  async function workspaces(sender: string, archived: boolean): Promise<ExtensionWorkspace[]> {
    const lists = await Promise.all([
      commands['workspaces.list']({}),
      ...(archived ? [commands['workspaces.list']({ archived: true })] : []),
    ])
    return lists
      .flatMap((list) => list.workspaces.map(extensionWorkspace))
      .filter((one) => !offIn(db, sender, one.repositoryId))
  }

  async function workspace(sender: string, id: string): Promise<ExtensionWorkspace> {
    mayTouch(sender, id)
    const found = (await workspaces(sender, true)).find((one) => one.id === id)
    if (!found) throw new ProtocolError('not_found', `There is no workspace ${id}.`)
    return found
  }

  /** The workspace's folder once its worktree is there. */
  async function folderOf(id: string): Promise<string> {
    const deadline = Date.now() + SETUP_WAIT_MS
    for (;;) {
      const row = db.reads.getWorkspace(id)
      if (!row) throw new ProtocolError('not_found', `There is no workspace ${id}.`)
      if (row.state === 'ready' || row.state === 'setting_up') return row.directoryPath
      if (row.state !== 'initializing') {
        throw new ProtocolError('invalid_input', `${shownName(row)} is ${row.state}.`)
      }
      if (Date.now() > deadline) {
        throw new ProtocolError('invalid_input', `${shownName(row)} isn’t set up yet.`)
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  async function checkBranch(repositoryId: string, branch: string): Promise<void> {
    const repo = db.reads.getRepo(repositoryId)
    if (repo?.kind !== 'repository') return
    // `@{…}` would name another branch.
    const valid =
      !branch.includes('@{') &&
      (await git(repo.rootPath, ['check-ref-format', '--branch', branch])).ok
    if (!valid) throw new ProtocolError('invalid_input', `${branch} isn’t a branch name.`)
  }

  return {
    async repositories(sender: string) {
      return (await commands['repos.list']({})).repos
        .filter((repo) => !offIn(db, sender, repo.id))
        .map((repo) => ({
          id: repo.id,
          name: repo.name,
          kind: repo.kind,
          defaultBranch: repo.defaultBranch,
          remoteUrl: repo.remoteUrl,
        }))
    },
    workspaces,
    workspace,

    async createWorkspace(sender: string, directory: string, input: NewWorkspace) {
      const { repositoryId, name, branch, baseBranch, firstSession, files } = input
      if (offIn(db, sender, repositoryId)) throw turnedOff(sender)
      // Both end up in git's arguments.
      for (const named of [branch, baseBranch]) {
        if (named !== undefined) await checkBranch(repositoryId, named)
      }
      const { workspace: made, initialized } = await createWorkspace(
        db,
        paths,
        {
          repoId: repositoryId,
          name,
          targetBranch: baseBranch,
          ...(branch !== undefined && { start: { branch } }),
        },
        {
          shellEnv,
          prepare: async ({ directoryPath }) => {
            for (const file of files) {
              await writeContextFile(directoryPath, directory, file.path, file.contents)
            }
          },
        },
      )
      const session = await sessions.create(made.id, {
        id: randomUUID(),
        title: firstSession.title,
      })
      // Sent once the workspace is set up, like the New workspace dialog's first message.
      const opening = sessions.openingChoice(session.id)
      await sessions.queue(session.id, {
        message: firstSession.message,
        ...opening,
        model: firstSession.model ?? opening.model,
        planMode: planning(),
        senderExtension: sender,
      })
      void initialized.then(async (done) => {
        if (done.state === 'ready') await sessions.sendQueued(done.id)
      })
      return { workspace: await workspace(sender, made.id), sessionId: session.id }
    },

    async setStatus(sender: string, id: string, status: WorkspaceStatus) {
      mayTouch(sender, id)
      await commands['workspaces.setStatus']({ id, status })
    },

    async createSession(
      sender: string,
      input: { workspaceId: string; title?: string; message?: string; model?: string },
    ) {
      await workspace(sender, input.workspaceId)
      const session = await sessions.create(input.workspaceId, {
        id: randomUUID(),
        title: input.title,
        model: input.model,
      })
      if (input.message !== undefined) {
        await sessions.send(session.id, {
          message: input.message,
          ...sessions.openingChoice(session.id),
          planMode: planning(),
          senderExtension: sender,
        })
      }
      return { sessionId: session.id }
    },

    async send(sender: string, sessionId: string, message: string, mode?: 'queue' | 'steer') {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', `There is no chat ${sessionId}.`)
      // Extensions reach workspaces' chats; a change's own are the user's.
      if (!session.workspaceId)
        throw new ProtocolError('not_found', `There is no chat ${sessionId}.`)
      mayTouch(sender, session.workspaceId)
      const planMode = planning()
      await sessions.send(sessionId, {
        ...sessions.openingChoice(sessionId),
        message,
        // Steered, it would join a turn that may not be planning: it waits for its own.
        mode: planMode ? 'queue' : mode,
        planMode,
        senderExtension: sender,
      })
    },

    async writeContext(sender: string, directory: string, workspaceId: string, file: ContextFile) {
      mayTouch(sender, workspaceId)
      return writeContextFile(await folderOf(workspaceId), directory, file.path, file.contents)
    },
  }
}
export type ExtensionApp = ReturnType<typeof createExtensionApp>
