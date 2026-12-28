import {
  type AgentAction,
  type CommandInput,
  type MergeMethod,
  type ProtocolError,
  type PullLatestResult,
  type PullRequest,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { useActiveChats } from './chats.ts'
import { useCenterTabs } from './diffs.ts'
import { keepSubscribed } from './subscribe.ts'

/** One subscription for each workspace being watched, shared by everything that shows it. */
type Watch = { list: PullRequest[] | undefined; listeners: Set<() => void>; stop: () => void }
const watched = new Map<string, Watch>()

function watchPullRequests(workspaceId: string, listener: () => void): () => void {
  let entry = watched.get(workspaceId)
  if (!entry) {
    const made: Watch = {
      list: undefined,
      listeners: new Set(),
      stop: keepSubscribed((retry) =>
        window.api.subscribe(
          'pullRequests.list',
          { workspaceId },
          {
            onItem: ({ pullRequests }) => {
              made.list = pullRequests
              for (const each of made.listeners) each()
            },
            onEnd: () => retry(),
          },
        ),
      ),
    }
    entry = made
    watched.set(workspaceId, entry)
  }
  entry.listeners.add(listener)
  const mine = entry
  return () => {
    mine.listeners.delete(listener)
    if (mine.listeners.size > 0) return
    mine.stop()
    if (watched.get(workspaceId) === mine) watched.delete(workspaceId)
  }
}

/**
 * A workspace's linked pull requests, live; undefined until the backend answers, and with no
 * workspace (''). Everything showing the same workspace shares one subscription.
 */
export function usePullRequests(workspaceId: string): PullRequest[] | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (workspaceId ? watchPullRequests(workspaceId, listener) : () => {}),
    [workspaceId],
  )
  return useSyncExternalStore(subscribe, () => watched.get(workspaceId)?.list)
}

/** The pull request the git header shows: an open one first, else the newest link. */
export function shownPullRequest(list: PullRequest[] | undefined): PullRequest | undefined {
  return list?.find((pr) => pr.state === 'open') ?? list?.[0]
}

/** Commit and push or Create PR from the menu, for the open workspace's git header to run. */
export const useAgentActionRequests = create<{
  request: { workspaceId: string; action: AgentAction; at: number } | undefined
  ask(workspaceId: string, action: AgentAction): void
}>((set) => ({
  request: undefined,
  ask: (workspaceId, action) => set({ request: { workspaceId, action, at: Date.now() } }),
}))

/** Sends one of the git header's prompts to the workspace's chat, and shows the chat. */
export function useAgentAction(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<
    { sessionId: string },
    ProtocolError,
    Omit<CommandInput<'workspaces.agentAction'>, 'workspaceId'>
  >({
    mutationFn: async (input) =>
      unwrap(
        await window.api.invoke('workspaces.agentAction', {
          workspaceId,
          // The chat on screen is the one asked.
          sessionId: useActiveChats.getState().active[workspaceId],
          ...input,
        }),
      ),
    onSuccess: async ({ sessionId }) => {
      await queryClient.invalidateQueries({ queryKey: ['sessions', workspaceId] })
      useActiveChats.getState().activate(workspaceId, sessionId)
      useCenterTabs.getState().show(workspaceId, 'chat')
    },
  })
}

/**
 * Where the workspace's branch stands. Refreshed when its files change (the diff stream), and
 * every so often for what that doesn't see, such as a push from a terminal.
 */
export function useBranchStatus(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['branch-status', workspaceId],
    queryFn: async () => unwrap(await window.api.invoke('git.branchStatus', { workspaceId })),
    enabled,
    refetchInterval: 10_000,
    retry: false,
  })
}

/** Pulls the target branch into the workspace; the branch status is read again after. */
export function usePullLatest(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<PullLatestResult, ProtocolError>({
    mutationFn: async () => unwrap(await window.api.invoke('git.pullLatest', { workspaceId })),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['branch-status', workspaceId] })
      void window.api.invoke('pullRequests.refresh', { workspaceId })
    },
  })
}

/** The repository's branches a workspace can target; read when the picker opens. */
export function useTargetBranches(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['target-branches', workspaceId],
    queryFn: async () => unwrap(await window.api.invoke('git.branches', { workspaceId })),
    enabled,
    retry: false,
  })
}

/** Changes a workspace's target branch; the diff and git header are read again after. */
export function useSetTargetBranch(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<unknown, ProtocolError, string>({
    mutationFn: async (targetBranch) =>
      unwrap(await window.api.invoke('git.setTargetBranch', { workspaceId, targetBranch })),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['diff', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['branch-status', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
      ])
      void window.api.invoke('pullRequests.refresh', { workspaceId })
    },
  })
}

export function usePullRequestLinks(workspaceId: string) {
  return {
    link: useMutation<PullRequest, ProtocolError, string>({
      mutationFn: async (url) => {
        const { pullRequest } = unwrap(
          await window.api.invoke('pullRequests.link', { workspaceId, url }),
        )
        // Its checks and mergeability now, not at the next poll.
        void window.api.invoke('pullRequests.refresh', { workspaceId })
        return pullRequest
      },
    }),
    unlink: useMutation<void, ProtocolError, string>({
      mutationFn: async (id) => {
        unwrap(await window.api.invoke('pullRequests.unlink', { id }))
      },
    }),
    close: useMutation<void, ProtocolError, string>({
      mutationFn: async (id) => {
        unwrap(await window.api.invoke('pullRequests.close', { id }))
      },
    }),
    markReady: useMutation<void, ProtocolError, string>({
      mutationFn: async (id) => {
        unwrap(await window.api.invoke('pullRequests.markReady', { id }))
      },
    }),
    replyToThread: useMutation<void, ProtocolError, { id: string; threadId: string; body: string }>(
      {
        mutationFn: async (input) => {
          unwrap(await window.api.invoke('pullRequests.replyToThread', input))
        },
      },
    ),
    resolveThread: useMutation<
      void,
      ProtocolError,
      { id: string; threadId: string; resolved: boolean }
    >({
      mutationFn: async (input) => {
        unwrap(await window.api.invoke('pullRequests.resolveThread', input))
      },
    }),
    refresh: useMutation<void, ProtocolError>({
      mutationFn: async () => {
        unwrap(await window.api.invoke('pullRequests.refresh', { workspaceId }))
      },
    }),
  }
}

/** The merge methods the pull request's repository allows, and the one to use. */
export function useMergeOptions(pullRequestId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['merge-options', pullRequestId],
    queryFn: async () =>
      unwrap(await window.api.invoke('pullRequests.mergeOptions', { id: pullRequestId ?? '' })),
    enabled: enabled && pullRequestId !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  })
}

/** Merging, auto-merge and approving. */
export function useMergeActions() {
  const queryClient = useQueryClient()
  return {
    merge: useMutation<
      { outcome: 'merged' | 'queued' | 'autoMerge' },
      ProtocolError,
      { id: string; method: MergeMethod; auto?: boolean }
    >({
      mutationFn: async (input) => unwrap(await window.api.invoke('pullRequests.merge', input)),
      // The method chosen is remembered.
      onSuccess: (_, { id }) => queryClient.invalidateQueries({ queryKey: ['merge-options', id] }),
    }),
    disableAutoMerge: useMutation<void, ProtocolError, string>({
      mutationFn: async (id) => {
        unwrap(await window.api.invoke('pullRequests.disableAutoMerge', { id }))
      },
    }),
    approve: useMutation<void, ProtocolError, string>({
      mutationFn: async (id) => {
        unwrap(await window.api.invoke('pullRequests.approve', { id }))
      },
    }),
  }
}
