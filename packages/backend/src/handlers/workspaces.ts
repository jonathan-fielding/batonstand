import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { ProtocolError } from '@batonstand/protocol'
import { repoName } from '../changes/members.ts'
import { initRepository, inspectRepository, listBranches } from '../git/repository.ts'
import { promptPreview } from '../github/prompts.ts'
import { describeRepository } from '../repos/description.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { repoHealth, suggestFolders } from '../system-check.ts'
import { archiveLogPath } from '../workspaces/archive.ts'
import { cancelSetupScript, hasSetup, isSetupRunning, runSetupScript } from '../workspaces/setup.ts'
import { type Kit, readTail, requireArchiver, statusOf, toRepo, workspaceMapper } from './shared.ts'

export function workspaceHandlers(kit: Kit) {
  const {
    db,
    paths,
    sessions,
    terminals,
    spotlight,
    archiver,
    shellEnv,
    githubApi,
    tellCoordinator,
    remover,
    actionMessage,
    sendQueued,
    runAgentAction,
    newWorkspace,
  } = kit
  return {
    'repos.suggestions': async () => ({
      folders: suggestFolders(
        homedir(),
        db.reads.listRepos().map((repo) => repo.rootPath),
      ),
    }),
    'repos.health': async ({ id }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'No such repository.')
      return repoHealth(repo.rootPath, repo.setupScript)
    },
    'workspaces.agentAction': (input) => runAgentAction(input),
    'reviews.prompt': async ({ workspaceId }) => ({
      message: await actionMessage(workspaceId, 'review'),
    }),
    'repos.list': () => ({ repos: db.reads.listRepos().map(toRepo) }),
    'repos.add': async ({ path, init }) => {
      if (init) await initRepository(path)
      const info = await inspectRepository(path)
      const { repo, existing } = await db.write('addRepo', info)
      if (existing) {
        throw new ProtocolError('already_exists', `“${repo.name}” is already added.`)
      }
      return { repo: toRepo(repo) }
    },
    'repos.description': async ({ id }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      return await describeRepository(repo, githubApi)
    },
    'repos.remove': async ({ id }) => {
      await remover.remove(id)
      return {}
    },
    'repos.promptPreview': async ({ id, key, text }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      return { text: promptPreview(key, text) }
    },
    'repos.update': async ({ id, setupScript, archiveScript, runScript, prompts, ...settings }) => {
      // First, so the setting isn't off while the repository's folder is still Spotlight's.
      if (settings.spotlightTesting === false) await spotlight?.stop(id)
      /** A blank script is no script. */
      const script = (text: string | null) => (text?.trim() ? text : null)
      const repo = await db.write('updateRepo', {
        id,
        ...(setupScript !== undefined && { setupScript: script(setupScript) }),
        ...(archiveScript !== undefined && { archiveScript: script(archiveScript) }),
        ...(runScript !== undefined && { runScript: script(runScript) }),
        // Blank instructions are none, so that the app's settings apply.
        ...(prompts !== undefined && {
          prompts: Object.fromEntries(Object.entries(prompts).filter(([, text]) => text?.trim())),
        }),
        ...settings,
      })
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      // Chats start again before their next turn, with the tools they may now have.
      if (settings.excludedExtensions) sessions?.refreshRunners()
      // Terminals of actions that are gone go with them.
      await terminals?.prune(repo.id)
      return { repo: toRepo(repo) }
    },
    'workspaces.list': ({ archived }) => ({
      workspaces: (archived ? db.reads.listArchivedWorkspaces() : db.reads.listWorkspaces()).map(
        workspaceMapper(db),
      ),
    }),
    'workspaces.archiveCheck': ({ id }) => requireArchiver(archiver).check(id),
    'workspaces.archive': async ({ id, ...discard }) => {
      const { workspace } = await requireArchiver(archiver).archive(id, discard)
      // The rest of its change carries on; the coordinator is told.
      const others = db.reads
        .listChangeWorkspaces(workspace.changeId)
        .filter((w) => w.id !== workspace.id && w.state !== 'archived')
      if (others.length > 0)
        void tellCoordinator(
          workspace.changeId,
          `${repoName(db, workspace.repoId, 'A workspace')}’s workspace was archived by the user. The other workspaces carry on.`,
        )
      return { workspace: workspaceMapper(db)(workspace) }
    },
    'workspaces.restore': async ({ id, newBranch }) => {
      const result = await requireArchiver(archiver).restore(id, { newBranch })
      if ('conflict' in result) return result
      void result.initialized.then(async (done) => {
        console.log(`[workspaces] ${done.name} (${done.id}) is restored: ${done.state}`)
        if (done.state === 'ready') await sendQueued(done.id)
      })
      return { workspace: workspaceMapper(db)(result.workspace) }
    },
    'workspaces.setStatus': async ({ id, status }) => {
      const workspace = db.reads.getWorkspace(id)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const usual = statusOf(workspace, db.reads.listPullRequests(id))
      await db.write('updateWorkspace', { id, manualStatus: status === usual ? null : status })
      return {}
    },
    'workspaces.rename': async ({ id, name }) => {
      if (!db.reads.getWorkspace(id)) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      await db.write('updateWorkspace', { id, title: name })
      return {}
    },
    'workspaces.markViewed': async ({ id }) => {
      if (!db.reads.getWorkspace(id)) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      await db.write('updateWorkspace', { id, lastViewedAt: Date.now() })
      return {}
    },
    'workspaces.create': async (input) => {
      const { workspace, sessionId } = await newWorkspace(input)
      return { workspace, sessionId }
    },
    'repos.branches': async ({ id }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      return { branches: await listBranches(repo.rootPath), defaultBranch: repo.defaultBranch }
    },
    'workspaces.runSetup': async ({ id }) => {
      if (!paths) throw new ProtocolError('internal', 'No workspaces folder is configured.')
      const workspace = db.reads.getWorkspace(id)
      const repo = workspace && db.reads.getRepo(workspace.repoId)
      if (!workspace || !repo)
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (workspace.state === 'archived') {
        throw new ProtocolError('invalid_input', 'Unarchive the workspace first.')
      }
      if (workspace.state === 'initializing' || isSetupRunning(id)) {
        throw new ProtocolError('invalid_input', 'The workspace is still being set up.')
      }
      if (!existsSync(workspace.directoryPath)) {
        throw new ProtocolError(
          'not_found',
          'The workspace’s folder is missing, so setup can’t run.',
        )
      }
      // Stored before replying, so a window that refreshes straight away sees it running.
      const started = await db.write('updateWorkspace', {
        id,
        state: hasSetup(db, repo, workspace) ? 'setting_up' : 'ready',
        error: null,
      })
      const done = runSetupScript(
        { db, logsDir: paths.logsDir, shellEnv },
        repo,
        started ?? workspace,
      )
      void done.then(async (row) => {
        console.log(`[workspaces] setup of ${row.name} ended: ${row.state}`)
        if (row.state === 'ready') await sendQueued(row.id)
      })
      return { workspace: workspaceMapper(db)(started ?? workspace) }
    },
    'workspaces.cancelSetup': ({ id }) => ({ cancelled: cancelSetupScript(id) }),
    'workspaces.readLog': ({ id, log }) => {
      const workspace = db.reads.getWorkspace(id)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (log === 'archive') return readTail(paths ? archiveLogPath(paths, id) : null)
      return readTail(log === 'setup' ? workspace.setupLogPath : workspace.initLogPath)
    },
  } satisfies Partial<CommandHandlers>
}
