import { existsSync } from 'node:fs'
import { mergeMethodSetting, ProtocolError } from '@batonstand/protocol'
import { settingWrite } from '../db/writes.ts'
import { branchStatus } from '../git/branch-status.ts'
import { pullLatest } from '../git/pull-latest.ts'
import { listBranches } from '../git/repository.ts'
import { listIssues, listPullRequests } from '../github/create-from.ts'
import {
  approve,
  autoMergeOrMerge,
  chooseMethod,
  closePullRequest,
  disableAutoMerge,
  HEAD_MISMATCH,
  localHead,
  mergePullRequest,
} from '../github/merge.ts'
import { replyToThread, resolveThread } from '../github/review-threads.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { requireCheckout } from '../workspaces/checkouts.ts'
import { type Kit, requireGitHub, requirePullRequests } from './shared.ts'

export function githubHandlers(kit: Kit) {
  const {
    db,
    sidebarUpdates,
    github,
    pullRequests,
    githubApi,
    onGitHub,
    linkedPull,
    settingsOf,
    forgetMergeSettings,
    threadOf,
  } = kit
  return {
    'github.signIn': () => requireGitHub(github).signIn(),
    'github.cancelSignIn': () => {
      requireGitHub(github).cancelSignIn()
      return {}
    },
    'github.signOut': async () => {
      await requireGitHub(github).signOut()
      return {}
    },
    'github.useSource': async ({ source }) => {
      await requireGitHub(github).useSource(source)
      return {}
    },
    'github.saveToken': async ({ token }) => ({
      login: await requireGitHub(github).saveToken(token),
    }),
    'github.recheck': () => requireGitHub(github).check(),
    'github.access': () => requireGitHub(github).access(),
    'pullRequests.link': async ({ workspaceId, url }) => ({
      pullRequest: await requirePullRequests(pullRequests).link(workspaceId, url),
    }),
    'pullRequests.unlink': async ({ id }) => {
      await requirePullRequests(pullRequests).unlink(id)
      return {}
    },
    'pullRequests.mergeOptions': async ({ id }) => {
      // Only the repository's settings: no status needed yet.
      const row = db.reads.getPullRequest(id)
      if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
      if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
      const api = githubApi
      const settings = await settingsOf(api, row.githubRepo)
      const remembered = db.reads.getSetting(mergeMethodSetting(row.githubRepo))
      return { ...settings, method: chooseMethod(settings, remembered) }
    },
    'pullRequests.merge': async ({ id, method, auto }) => {
      const service = requirePullRequests(pullRequests)
      const { row, status, api, pull } = linkedPull(id)
      const workspace = db.reads.getWorkspace(row.workspaceId)
      if (!workspace || workspace.state === 'archived' || !existsSync(workspace.directoryPath)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files to merge from.')
      }
      const settings = await settingsOf(api, row.githubRepo)
      if (!settings.methods.includes(method)) {
        forgetMergeSettings(row.githubRepo)
        throw new ProtocolError(
          'invalid_input',
          `${row.githubRepo} doesn’t allow ${method} merges.`,
        )
      }
      if (auto && !settings.autoMergeAllowed) {
        throw new ProtocolError('invalid_input', `${row.githubRepo} doesn’t allow auto-merge.`)
      }
      // Merge exactly what the workspace has, and only if GitHub has the same.
      const { checkout } = requireCheckout(db, row.workspaceId)
      const sha = await localHead(checkout.path)
      let githubHead = status.headSha
      if (sha !== githubHead) {
        await service.refresh(row.workspaceId)
        githubHead = db.reads.getPullRequest(id)?.status?.headSha ?? githubHead
      }
      if (sha !== githubHead) throw new ProtocolError('invalid_input', HEAD_MISMATCH)
      const outcome = auto
        ? await autoMergeOrMerge(api, pull, method, sha)
        : await mergePullRequest(api, pull, method, sha)
      await db.write('setSetting', settingWrite(mergeMethodSetting(row.githubRepo), method))
      await service.refresh(row.workspaceId)
      return { outcome }
    },
    'pullRequests.disableAutoMerge': async ({ id }) => {
      const { row, api, pull } = linkedPull(id)
      await disableAutoMerge(api, pull)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.approve': async ({ id }) => {
      const { row, status, api, pull } = linkedPull(id)
      await approve(api, pull, status.headSha)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.replyToThread': async ({ id, threadId, body }) => {
      const { row, api } = threadOf(id, threadId)
      await replyToThread(api, threadId, body)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.resolveThread': async ({ id, threadId, resolved }) => {
      const { row, api } = threadOf(id, threadId)
      await resolveThread(api, threadId, resolved)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.close': async ({ id }) => {
      const service = requirePullRequests(pullRequests)
      const { row, api, pull } = linkedPull(id)
      await closePullRequest(api, pull)
      await service.refresh(row.workspaceId)
      return {}
    },
    'pullRequests.markReady': async ({ id }) => {
      const service = requirePullRequests(pullRequests)
      const { row, api, pull } = linkedPull(id)
      await api.graphql(
        'mutation ($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
        { id: pull.nodeId },
      )
      await service.refresh(row.workspaceId)
      return {}
    },
    'git.branchStatus': async ({ workspaceId }) => {
      const { workspace, checkout } = requireCheckout(db, workspaceId)
      if (workspace.state === 'archived' || !existsSync(checkout.path)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files.')
      }
      return branchStatus(checkout.path, checkout.targetBranch)
    },
    'git.pullLatest': async ({ workspaceId }) => {
      const { workspace, checkout } = requireCheckout(db, workspaceId)
      if (workspace.state === 'archived' || !existsSync(checkout.path)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files.')
      }
      return pullLatest(checkout.path, checkout.targetBranch)
    },
    'git.branches': async ({ workspaceId }) => {
      const { checkout } = requireCheckout(db, workspaceId)
      return { branches: await listBranches(checkout.repo.rootPath) }
    },
    'git.setTargetBranch': async ({ workspaceId, targetBranch }) => {
      const { workspace, checkout } = requireCheckout(db, workspaceId)
      const branch = targetBranch.replace(/^refs\/heads\//, '')
      if (!(await listBranches(checkout.repo.rootPath)).includes(branch)) {
        throw new ProtocolError('invalid_input', `There’s no branch ${branch} in this repository.`)
      }
      await db.write('updateWorkspace', { id: workspace.id, targetBranch: branch })
      sidebarUpdates?.notify()
      return {}
    },
    'pullRequests.refresh': async ({ workspaceId }) => {
      await requirePullRequests(pullRequests).refresh(workspaceId)
      return {}
    },
    'repos.pullRequests': async ({ id }) => {
      const { github, api } = await onGitHub(id)
      return { pullRequests: await listPullRequests(api, github) }
    },
    'repos.issues': async ({ id }) => {
      const { github, api } = await onGitHub(id)
      return { issues: await listIssues(api, github) }
    },
  } satisfies Partial<CommandHandlers>
}
