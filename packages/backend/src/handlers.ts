import {
  type AgentAction,
  BRANCH_PREFIX_SETTING,
  type CommandInput,
  ProtocolError,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  type RepoPromptKey,
  repoPrompt,
  type SettingKeyOf,
} from '@batonstand/protocol'
import { createAttachmentService } from './attachments/service.ts'
import { createChangeCommands } from './changes/commands.ts'
import { repoName, tellCoordinator as tellCoordinatorOf } from './changes/members.ts'
import { changePullRequestNote } from './changes/pull-requests.ts'
import { createDiffService } from './diff/service.ts'
import { createContentSearch } from './files/grep.ts'
import { createImageReader } from './files/image.ts'
import { workerRanker } from './files/ranker.ts'
import { createFileReader } from './files/read.ts'
import { createFileSearch } from './files/search.ts'
import { createFileLister } from './files/tree.ts'
import { prefersRebase } from './git/pull-latest.ts'
import { findRemote, githubRepo } from './git/repository.ts'
import { collectFailedChecks } from './github/ci-logs.ts'
import type { GitHubClient } from './github/client.ts'
import { fromBranch, fromIssue, fromPullRequest, type Started } from './github/create-from.ts'
import { type MergeSettings, mergeSettings } from './github/merge.ts'
import { type ActionContext, agentActionPrompt } from './github/prompts.ts'
import { fileHandlers } from './handlers/files.ts'
import { githubHandlers } from './handlers/github.ts'
import { pluginHandlers } from './handlers/plugins.ts'
import { sessionHandlers } from './handlers/sessions.ts'
import { settingHandlers } from './handlers/settings.ts'
import {
  changeViews,
  type HandlerContext,
  type Kit,
  requireArchiver,
  requireSessions,
  requireTerminals,
  workspaceMapper,
} from './handlers/shared.ts'
import { terminalHandlers } from './handlers/terminals.ts'
import { workspaceHandlers } from './handlers/workspaces.ts'
import { createOpenIn } from './open-in/service.ts'
import { createReviewService } from './reviews/service.ts'
import type { CommandHandlers } from './rpc-server.ts'
import { createThemeService } from './themes/service.ts'
import { requireCheckout } from './workspaces/checkouts.ts'
import { createWorkspace, validBranchPrefix } from './workspaces/create.ts'
import { createRepoRemover } from './workspaces/remove.ts'

export function createCommandHandlers({
  db,
  secrets,
  paths,
  sessions,
  sidebarUpdates,
  changeFolder,
  references,
  terminals,
  signInCommand,
  spotlight,
  mcp,
  archiver,
  github,
  shellEnv,
  pullRequests,
  githubApi,
  rgPath,
  themesDir,
  plugins,
  extensions,
  safeMode = false,
  searchWorker,
  openIn: openInOptions,
  artifacts,
  usage,
}: HandlerContext): CommandHandlers {
  const themes = createThemeService(themesDir, safeMode ? undefined : plugins?.themeFolders)
  const diffs = createDiffService(db)
  const reviews = createReviewService(db)
  const attachments = createAttachmentService(db, paths?.draftsDir)
  /** A short note to the change's coordinator, queued behind what it is doing. */
  const tellCoordinator = (changeId: string, message: string) =>
    sessions ? tellCoordinatorOf(db, sessions, changeId, message) : Promise.resolve()
  const remover = createRepoRemover({
    db,
    archiver,
    spotlight,
    artifacts,
    references,
    changeLost: (changeId, repo) =>
      tellCoordinator(
        changeId,
        `${repo} was removed from Batonstand with its repository, so its workspace is gone from this change. The others carry on.`,
      ),
  })
  /** A text setting, unless it's unset or blank. */
  const textSetting = (key: SettingKeyOf<string>) => db.reads.getSetting(key).trim() || undefined
  /** The message a git header button sends the workspace's agent. */
  /** What a pull request says about its change, when the change has several workspaces. */
  const changeNoteFor = (workspace: { id: string; changeId: string; dependsOn: string | null }) => {
    const change = db.reads.getChange(workspace.changeId)
    if (!change) return undefined
    const live = db.reads.listChangeWorkspaces(change.id).filter((w) => w.archivedAt === null)
    if (live.length < 2) return undefined
    const nameOf = (w: { repoId: string }) => repoName(db, w.repoId, 'another repository')
    const view = changeViews(db)(change)
    const after = live.find((w) => w.id === workspace.dependsOn)
    return changePullRequestNote({
      title: view.title,
      goal: change.goal,
      refs: db.reads.listChangeRefs().filter((r) => r.changeId === change.id),
      others: live.filter((w) => w.id !== workspace.id).map(nameOf),
      releaseAfter: after ? nameOf(after) : null,
      breaking: change.breaking.find((b) => b.workspaceId === workspace.id) ?? null,
    })
  }
  const actionMessage = async (
    workspaceId: string,
    action: AgentAction,
    options: Pick<ActionContext, 'draft' | 'title' | 'body'> = {},
  ) => {
    const { workspace, checkout } = requireCheckout(db, workspaceId)
    const aboutPull =
      action === 'fixChecks' || action === 'addressReview' || action === 'resolveConflicts'
    const remote = await findRemote(checkout.repo.rootPath)
    const context: ActionContext = {
      branch: checkout.branch,
      targetBranch: checkout.targetBranch,
      remote: remote?.remote,
      ...options,
    }
    if (action === 'createPullRequest') context.change = changeNoteFor(workspace)
    if (aboutPull) {
      const mine = db.reads.listPullRequests(workspaceId).find((pr) => pr.state === 'open')
      if (mine) context.pullRequest = { number: mine.number, githubRepo: mine.githubRepo }
      if (action === 'fixChecks' && mine?.status && githubApi) {
        context.failedChecks = await collectFailedChecks(
          githubApi,
          workspace.directoryPath,
          mine.status.checks,
        )
      }
      if (action === 'resolveConflicts') {
        context.prefersRebase = await prefersRebase(checkout.path)
      }
    }
    const own = (key: RepoPromptKey) => repoPrompt(checkout.repo.prompts, key)
    if (action === 'review') {
      context.preferences = own('review') ?? textSetting(REVIEW_PREFERENCES_SETTING)
    } else if (action !== 'commitAndPush' && action !== 'addressReview') {
      context.instructions = own(action)
    }
    return agentActionPrompt(action, context)
  }
  /** A repository on GitHub, its remote and the API, for what needs GitHub. */
  const onGitHub = async (repoId: string) => {
    const repo = db.reads.getRepo(repoId)
    if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
    const remote = await findRemote(repo.rootPath)
    const github = githubRepo(remote?.url)
    if (!remote || !github) {
      throw new ProtocolError('invalid_input', `${repo.name} isn’t on GitHub.`)
    }
    if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    return { repo, remote: remote.remote, github, api: githubApi }
  }
  /** A linked pull request GitHub has been asked about, to act on. */
  const linkedPull = (id: string) => {
    const row = db.reads.getPullRequest(id)
    if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
    const signIn = github?.status().state
    // Signed out is why there's no status, so say that rather than that it wasn't asked.
    if (!githubApi || (!row.status && (signIn === 'signed_out' || signIn === 'reconnect_needed'))) {
      throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    }
    if (!row.status) {
      throw new ProtocolError('invalid_input', 'GitHub hasn’t been asked about it yet.')
    }
    const pull = { githubRepo: row.githubRepo, number: row.number, nodeId: row.status.nodeId }
    return { row, status: row.status, api: githubApi, pull }
  }
  /** Repositories' merge settings, asked for again after ten minutes. */
  const mergeSettingsCache = new Map<string, { at: number; settings: MergeSettings }>()
  const forgetMergeSettings = (githubRepo: string) => mergeSettingsCache.delete(githubRepo)
  const settingsOf = async (api: GitHubClient, githubRepo: string) => {
    const cached = mergeSettingsCache.get(githubRepo)
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.settings
    const settings = await mergeSettings(api, githubRepo)
    mergeSettingsCache.set(githubRepo, { at: Date.now(), settings })
    return settings
  }
  /** A linked pull request and one of its review threads, as GitHub last listed them. */
  const threadOf = (id: string, threadId: string) => {
    const row = db.reads.getPullRequest(id)
    if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
    if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    if (!row.status?.threads?.some((thread) => thread.id === threadId)) {
      throw new ProtocolError('not_found', 'That review thread is no longer on the pull request.')
    }
    return { row, api: githubApi }
  }
  /** The files a chat's messages hold: sent or waiting, or taken back by a rewind. */
  const attachmentsHeld = () => {
    const held = new Set<string>()
    for (const workspace of db.reads.listWorkspaces()) {
      for (const session of db.reads.listSessions(workspace.id)) {
        for (const path of sessions?.attachmentPaths(session.id) ?? []) held.add(path)
      }
    }
    return held
  }
  const searchFiles = createFileSearch(db, searchWorker ? workerRanker(searchWorker) : undefined)
  const searchContents = createContentSearch(db, rgPath)
  const readFile = createFileReader(db)
  const readImage = createImageReader(db)
  const listFolder = createFileLister(db)
  const otherApps = createOpenIn(db, openInOptions)
  /** Sends messages that were waiting for a workspace to be ready. */
  const sendQueued = async (workspaceId: string) => {
    try {
      const sent = await sessions?.sendQueued(workspaceId)
      if (sent) console.log(`[sessions] sent ${sent} queued message(s) in ${workspaceId}`)
    } catch (error) {
      console.error(`[sessions] couldn’t send queued messages in ${workspaceId}:`, error)
    }
  }

  /** A change as windows see it; throws when it's gone. */
  const requireChange = (id: string) => {
    const row = db.reads.getChange(id)
    if (!row) throw new ProtocolError('not_found', 'That change no longer exists.')
    return changeViews(db)(row)
  }

  /** Asks a workspace's agent to do what a git header button does. */
  const runAgentAction = async ({
    workspaceId,
    action,
    sessionId,
    ...options
  }: CommandInput<'workspaces.agentAction'>) => {
    const service = requireSessions(sessions)
    const message = await actionMessage(workspaceId, action, options)
    // The chat on screen, or else the workspace's first open one.
    const open = service.list(workspaceId).filter((chat) => chat.closedAt === null)
    const session =
      open.find((chat) => chat.id === sessionId) ?? open[0] ?? (await service.create(workspaceId))
    const opening = service.openingChoice(session.id)
    const review = action === 'review' ? textSetting(REVIEW_MODEL_SETTING) : undefined
    await service.send(session.id, {
      message,
      mode: 'queue',
      ...opening,
      ...(review && { model: review }),
    })
    return { sessionId: session.id }
  }

  /** Makes a workspace, in a change of its own or joining `changeId`, with its first chat. */
  const newWorkspace = async (
    {
      initialMessage,
      from,
      agent,
      references: toRead,
      ...input
    }: CommandInput<'workspaces.create'>,
    {
      keepFiles = false,
      briefedLater = false,
    }: {
      /** The first message's files go to other workspaces too: they're dropped after. */
      keepFiles?: boolean
      /**
       * Its first chat is made and the files delivered, but the message isn't queued: the
       * change's coordinator gives the agent its part instead.
       */
      briefedLater?: boolean
    } = {},
  ) => {
    if (!paths) throw new ProtocolError('internal', 'No workspaces folder is configured.')
    remover.requireStaying(input.repoId)
    // A new workspace is about to be used: bring Copilot's models up to date if they're old.
    sessions?.warmCopilotModels()
    const service = initialMessage ? requireSessions(sessions) : undefined
    const { files: filePaths = [], ...message } = initialMessage ?? { message: '' }
    // Checked before anything is created.
    const files = filePaths.length > 0 ? await attachments.find(null, filePaths) : []
    // Created from something: where it starts, and what comes with it.
    let started: Started | undefined
    if (from?.kind === 'branch') {
      const repo = db.reads.getRepo(input.repoId)
      const remote = repo && (await findRemote(repo.rootPath))
      started = remote
        ? fromBranch(remote.remote, from.branch)
        : { start: { branch: from.branch, reuse: true } }
    } else if (from) {
      const { repo, remote, github, api } = await onGitHub(input.repoId)
      started =
        from.kind === 'pullRequest'
          ? await fromPullRequest(api, github, remote, from.number)
          : await fromIssue(
              api,
              github,
              from.number,
              await validBranchPrefix(repo.rootPath, db.reads.getSetting(BRANCH_PREFIX_SETTING)),
            )
    }
    if (started?.issueFile) {
      const { name, content } = started.issueFile
      files.push(
        await attachments.add({
          workspaceId: null,
          name,
          data: Buffer.from(content).toString('base64'),
        }),
      )
    }
    const { workspace, initialized } = await createWorkspace(
      db,
      paths,
      {
        ...input,
        ...(started?.targetBranch && { targetBranch: started.targetBranch }),
        ...(started && { start: started.start }),
      },
      {
        shellEnv,
        ...(files.length > 0 && {
          prepare: (made) => attachments.deliver(files, made.directoryPath, { keep: keepFiles }),
        }),
      },
    )
    // What the change reads for context is copied while the workspace is set up.
    for (const reference of toRead ?? []) {
      await references?.add(workspace.changeId, reference).catch((error: Error) => {
        console.error(`[workspaces] couldn’t read ${reference.repoId} for context:`, error)
      })
    }
    // The first message waits in a new chat until setup has finished.
    let sessionId: string | undefined
    if (service && initialMessage) {
      sessionId = (await service.create(workspace.id, { agent })).id
      if (!briefedLater) {
        await service.queue(sessionId, {
          ...message,
          ...(files.length > 0 && { attachments: files }),
        })
      }
    }
    void initialized.then(async (done) => {
      console.log(`[workspaces] ${done.name} (${done.id}) is ${done.state}`)
      if (done.state === 'failed') {
        await tellCoordinator(
          done.changeId,
          `${repoName(db, done.repoId, 'A workspace')}'s workspace couldn’t be set up: ${done.error ?? 'its setup script failed'}. Don’t wait on it; the user has been told.`,
        )
        return
      }
      // Bound to the pull request it was made from.
      if (started?.pullRequestUrl && pullRequests) {
        await pullRequests
          .link(done.id, started.pullRequestUrl)
          .catch((error) => console.error(`[workspaces] linking ${done.name}:`, error))
      }
      // The agent starts knowing what it may read.
      await references?.settled(done.changeId)
      if (done.state === 'ready') await sendQueued(done.id)
    })
    // The others' agents now share a change: they get its tools when they next start a turn.
    if (input.changeId && sessions) {
      const ids = db.reads
        .listChangeWorkspaces(input.changeId)
        .flatMap((member) => sessions.list(member.id).map((chat) => chat.id))
      sessions.refreshRunners(ids)
    }
    return { workspace: workspaceMapper(db)(workspace), sessionId, initialized }
  }

  const changeCommands = createChangeCommands({
    db,
    archiver: () => requireArchiver(archiver),
    terminals: () => requireTerminals(terminals),
    sessions: () => requireSessions(sessions),
    changeFolder,
    references,
    attachments,
    newWorkspace,
    runAgentAction,
    sendQueued,
    requireChange,
    changeViews: () => changeViews(db),
    workspaceMapper: () => workspaceMapper(db),
  })

  const kit: Kit = {
    db,
    secrets,
    paths,
    sessions,
    sidebarUpdates,
    changeFolder,
    terminals,
    signInCommand,
    spotlight,
    mcp,
    archiver,
    github,
    shellEnv,
    pullRequests,
    githubApi,
    rgPath,
    themesDir,
    plugins,
    extensions,
    safeMode,
    searchWorker,
    artifacts,
    usage,
    themes,
    diffs,
    reviews,
    attachments,
    remover,
    tellCoordinator,
    textSetting,
    actionMessage,
    onGitHub,
    linkedPull,
    settingsOf,
    forgetMergeSettings,
    threadOf,
    attachmentsHeld,
    searchFiles,
    searchContents,
    readFile,
    readImage,
    listFolder,
    otherApps,
    sendQueued,
    runAgentAction,
    newWorkspace,
  }
  return {
    ...settingHandlers(kit),
    ...githubHandlers(kit),
    ...workspaceHandlers(kit),
    ...changeCommands,
    ...sessionHandlers(kit),
    ...fileHandlers(kit),
    ...pluginHandlers(kit),
    ...terminalHandlers(kit),
  }
}

export type { HandlerContext } from './handlers/shared.ts'
export { countStream, createStreamHandlers } from './handlers/streams.ts'
