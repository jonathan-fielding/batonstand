import { randomUUID } from 'node:crypto'
import {
  type Change,
  EXTENSION_PLAN_SETTING,
  type ExtensionChange,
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
  changeId?: string
  name?: string
  branch?: string
  baseBranch?: string
  firstSession: { message: string; model?: string; title?: string }
  files: ContextFile[]
}

export interface NewChange {
  title?: string
  goal?: string
  branch?: string
  repositories: { repositoryId: string; baseBranch?: string }[]
  refs?: { kind: string; key: string; url: string; title?: string | null }[]
  firstMessage: { message: string; model?: string }
  files: ContextFile[]
}

/** What the coordinator is given: the extension's message, and where its files are. */
function coordinatorMessage(message: string, directory: string, files: ContextFile[]): string {
  if (files.length === 0) return message
  return [
    message,
    '',
    'Files given with it, in each workspace at the same path:',
    ...files.map((f) => `- ${directory}/${f.path}`),
  ].join('\n')
}

/** How long a workspace may take to be set up before its first message gives up waiting. */
const READY_WAIT_MS = 10 * 60_000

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
  changeId: workspace.changeId,
  createdAt: workspace.createdAt,
  lastActivityAt: workspace.lastActivityAt,
})

const extensionChange = (change: Change, workspaceIds: string[]): ExtensionChange => ({
  id: change.id,
  title: change.title,
  goal: change.goal,
  branch: change.branch,
  workspaceIds,
  refs: change.refs.map(({ kind, key, url, title }) => ({ kind, key, url, title })),
  status: change.status,
  archived: change.archivedAt !== null,
  createdAt: change.createdAt,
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

  /**
   * Polls a workspace until `check` accepts it. `check` answers true to stop, false to go on
   * waiting, or the reason to give up.
   */
  async function waitFor(
    id: string,
    ms: number,
    check: (row: NonNullable<ReturnType<typeof db.reads.getWorkspace>>) => boolean | string,
    late: string,
  ) {
    const deadline = Date.now() + ms
    for (;;) {
      const row = db.reads.getWorkspace(id)
      if (!row) throw new ProtocolError('not_found', `There is no workspace ${id}.`)
      const done = check(row)
      if (done === true) return row
      if (typeof done === 'string') throw new ProtocolError('invalid_input', done)
      if (Date.now() > deadline) throw new ProtocolError('invalid_input', late)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  /** The workspace's folder once its worktree is there. */
  async function folderOf(id: string): Promise<string> {
    const row = await waitFor(
      id,
      SETUP_WAIT_MS,
      (one) =>
        one.state === 'ready' ||
        one.state === 'setting_up' ||
        (one.state !== 'initializing' && `${shownName(one)} is ${one.state}.`),
      'It isn’t set up yet.',
    )
    return row.directoryPath
  }

  async function checkBranch(repositoryId: string, branch: string): Promise<void> {
    const repo = db.reads.getRepo(repositoryId)
    if (!repo) return
    // `@{…}` would name another branch.
    const valid =
      !branch.includes('@{') &&
      (await git(repo.rootPath, ['check-ref-format', '--branch', branch])).ok
    if (!valid) throw new ProtocolError('invalid_input', `${branch} isn’t a branch name.`)
  }

  /** Every change it may see: its workspaces in repositories it is turned off in are left out. */
  async function changes(sender: string, archived: boolean): Promise<ExtensionChange[]> {
    const lists = await Promise.all([
      commands['changes.list']({}),
      ...(archived ? [commands['changes.list']({ archived: true })] : []),
    ])
    return lists
      .flatMap((list) => list.changes)
      .map((change) =>
        extensionChange(
          change,
          change.workspaceIds.filter((id) => !offInWorkspace(db, sender, id)),
        ),
      )
      .filter((change) => change.workspaceIds.length > 0)
  }

  async function change(sender: string, id: string): Promise<ExtensionChange> {
    const found = (await changes(sender, true)).find((one) => one.id === id)
    if (!found) throw new ProtocolError('not_found', `There is no change ${id}.`)
    return found
  }

  /** Waits until the workspace is set up, so that a message queued for it can be sent. */
  const untilReady = (id: string) =>
    waitFor(
      id,
      READY_WAIT_MS,
      (row) =>
        row.state === 'ready' ||
        (['archived', 'failed'].includes(row.state) && 'The workspace didn’t come up.'),
      'It took too long.',
    )

  /**
   * Makes the workspace's first chat and writes the extension's files into it, once its folder
   * is there. `written` settles when they are.
   */
  async function prepareAgent(
    directory: string,
    workspaceId: string,
    files: ContextFile[],
  ): Promise<{ workspaceId: string; sessionId: string; written: Promise<void> }> {
    const session = await sessions.create(workspaceId, { id: randomUUID() })
    const written = (async () => {
      if (files.length === 0) return
      const folder = await folderOf(workspaceId)
      for (const file of files) await writeContextFile(folder, directory, file.path, file.contents)
    })()
    return { workspaceId, sessionId: session.id, written }
  }

  /** Sends the agent its first message once its files are written and it is set up. */
  async function tellAgent(
    sender: string,
    { workspaceId, sessionId, written }: Awaited<ReturnType<typeof prepareAgent>>,
    first: { message: string; model?: string },
  ): Promise<void> {
    // The files come first, so they're there when the agent starts and reads them.
    await written
    const opening = sessions.openingChoice(sessionId)
    await sessions.queue(sessionId, {
      message: first.message,
      ...opening,
      model: first.model ?? opening.model,
      planMode: planning(),
      senderExtension: sender,
    })
    await untilReady(workspaceId)
    await sessions.sendQueued(workspaceId)
  }

  /**
   * Starts the workspace's agent on a first message: sent once the workspace is set up, and
   * has the files the extension gave it.
   */
  async function startAgent(
    sender: string,
    directory: string,
    workspaceId: string,
    first: { message: string; model?: string },
    files: ContextFile[],
  ): Promise<string> {
    const prepared = await prepareAgent(directory, workspaceId, files)
    void tellAgent(sender, prepared, first).catch((error) =>
      console.error('[extensions] starting a change’s agent:', error),
    )
    return prepared.sessionId
  }

  /**
   * In a change of several workspaces, what the extension asked goes to the change's
   * coordinator, which gives each agent its part; their chats wait for it. Sent once the
   * files are written. If the coordinator can't be had, each agent is told directly instead.
   */
  async function briefCoordinator(
    sender: string,
    directory: string,
    changeId: string,
    prepared: Awaited<ReturnType<typeof prepareAgent>>[],
    first: { message: string; model?: string },
    files: ContextFile[],
    /** What the coordinator is told, if not the first message itself. */
    asked = first.message,
  ): Promise<void> {
    try {
      const coordinator = await sessions.coordinator(changeId)
      await Promise.allSettled(prepared.map((p) => p.written))
      const opening = sessions.openingChoice(coordinator.id)
      await sessions.send(coordinator.id, {
        ...opening,
        message: coordinatorMessage(asked, directory, files),
        model: first.model ?? opening.model,
        planMode: planning(),
        senderExtension: sender,
      })
    } catch (error) {
      console.error('[extensions] couldn’t brief the coordinator:', error)
      await Promise.all(
        prepared.map((p) =>
          tellAgent(sender, p, first).catch((failure) =>
            console.error('[extensions] starting a change’s agent:', failure),
          ),
        ),
      )
    }
  }

  return {
    async repositories(sender: string) {
      return (await commands['repos.list']({})).repos
        .filter((repo) => !offIn(db, sender, repo.id))
        .map((repo) => ({
          id: repo.id,
          name: repo.name,
          kind: 'repository' as const,
          defaultBranch: repo.defaultBranch,
          remoteUrl: repo.remoteUrl,
        }))
    },
    workspaces,
    workspace,

    async createWorkspace(sender: string, directory: string, input: NewWorkspace) {
      const { repositoryId, changeId, name, branch, baseBranch, firstSession, files } = input
      if (offIn(db, sender, repositoryId)) throw turnedOff(sender)
      // A change it can't see isn't one it can join.
      if (changeId) await change(sender, changeId)
      // Both end up in git's arguments.
      for (const named of [branch, baseBranch]) {
        if (named !== undefined) await checkBranch(repositoryId, named)
      }
      const { workspace: made, initialized } = await createWorkspace(
        db,
        paths,
        {
          repoId: repositoryId,
          ...(changeId && { changeId }),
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

    async changes(sender: string, includeArchived: boolean) {
      return changes(sender, includeArchived)
    },

    async change(sender: string, id: string) {
      return change(sender, id)
    },

    async createChange(sender: string, directory: string, input: NewChange) {
      const { title, goal, branch, repositories, refs, firstMessage, files } = input
      if (new Set(repositories.map((r) => r.repositoryId)).size < repositories.length) {
        throw new ProtocolError('invalid_input', 'A change has one workspace in each repository.')
      }
      for (const { repositoryId, baseBranch } of repositories) {
        if (offIn(db, sender, repositoryId)) throw turnedOff(sender)
        for (const named of [branch, baseBranch]) {
          if (named !== undefined) await checkBranch(repositoryId, named)
        }
      }
      const made = await commands['changes.create']({
        ...(title && { title }),
        ...(goal && { goal }),
        ...(branch && { branch }),
        workspaces: repositories.map(({ repositoryId, baseBranch }) => ({
          repoId: repositoryId,
          ...(baseBranch && { targetBranch: baseBranch }),
        })),
        ...(refs && { refs }),
      })
      if (made.workspaces.length > 1) {
        const prepared = await Promise.all(
          made.workspaces.map((w) => prepareAgent(directory, w.id, files)),
        )
        void briefCoordinator(sender, directory, made.change.id, prepared, firstMessage, files)
      } else {
        await Promise.all(
          made.workspaces.map((w) => startAgent(sender, directory, w.id, firstMessage, files)),
        )
      }
      return {
        change: await change(sender, made.change.id),
        workspaces: made.workspaces.map(extensionWorkspace),
        failed: made.failed.map(({ repoId, message }) => ({ repositoryId: repoId, message })),
      }
    },

    async addWorkspace(
      sender: string,
      directory: string,
      input: {
        changeId: string
        repositoryId: string
        baseBranch?: string
        firstMessage: { message: string; model?: string }
        files: ContextFile[]
      },
    ) {
      const { changeId, repositoryId, baseBranch, firstMessage, files } = input
      await change(sender, changeId)
      if (offIn(db, sender, repositoryId)) throw turnedOff(sender)
      if (baseBranch !== undefined) await checkBranch(repositoryId, baseBranch)
      const { workspace: made } = await commands['workspaces.create']({
        repoId: repositoryId,
        changeId,
        ...(baseBranch && { targetBranch: baseBranch }),
      })
      // Joining others: the coordinator gives its agent its part, knowing the rest.
      const others = db.reads
        .listChangeWorkspaces(changeId)
        .filter((w) => w.archivedAt === null && w.id !== made.id)
      let sessionId: string
      if (others.length > 0) {
        const prepared = await prepareAgent(directory, made.id, files)
        const repo = db.reads.getRepo(repositoryId)?.name ?? 'another repository'
        void briefCoordinator(
          sender,
          directory,
          changeId,
          [prepared],
          firstMessage,
          files,
          `A workspace in ${repo} has joined this change. Give its agent its part of this:\n\n${firstMessage.message}`,
        )
        sessionId = prepared.sessionId
      } else {
        sessionId = await startAgent(sender, directory, made.id, firstMessage, files)
      }
      return { workspace: await workspace(sender, made.id), sessionId }
    },

    async setNotes(sender: string, changeId: string, text: string) {
      await change(sender, changeId)
      await commands['changes.setNotes']({ id: changeId, text })
    },

    async link(
      sender: string,
      changeId: string,
      refs: { kind: string; key: string; url: string; title?: string | null }[],
    ) {
      await change(sender, changeId)
      await db.write('addChangeRefs', { changeId, refs })
      return change(sender, changeId)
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
