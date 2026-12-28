import {
  type CommandInput,
  type ProtocolError,
  type Repo,
  type RepoPromptKey,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

const reposKey = ['repos'] as const

/**
 * What a repository says it is: GitHub's description, else its package.json's; null when
 * neither has one. Kept for a while: it rarely changes, and GitHub is asked at most that often.
 */
export function useRepoDescription(repoId: string) {
  return useQuery({
    queryKey: ['repo-description', repoId],
    queryFn: async () => unwrap(await window.api.invoke('repos.description', { id: repoId })),
    staleTime: 10 * 60_000,
    retry: false,
  })
}

/** Repositories in sidebar order. */
export function useRepos() {
  return useQuery({
    queryKey: reposKey,
    queryFn: async () => unwrap(await window.api.invoke('repos.list', {})).repos,
  })
}

/** Names a workspace's repository, from the repositories loaded; "repository" until then, or once it's gone. */
export function useRepoName(): (workspace: { repoId: string }) => string {
  const repos = useRepos().data
  return (workspace) => repos?.find((r) => r.id === workspace.repoId)?.name ?? 'repository'
}

/**
 * Add repository → Open project: pick a folder, then add the git repository in it.
 * Resolves to null when the picker is cancelled. A plain folder isn't an error: it sets
 * `needsInit`, for a dialog that offers to make it a repository (`init`).
 */
export function useAddRepository() {
  const queryClient = useQueryClient()
  const [needsInit, setNeedsInit] = useState<string | null>(null)
  const mutation = useMutation<
    Repo | null,
    ProtocolError,
    { path: string; init?: true } | undefined
  >({
    mutationFn: async (request) => {
      const path =
        request?.path ?? (await window.api.pickFolder({ title: 'Select project directory' }))
      if (!path) return null
      const result = await window.api.invoke('repos.add', { path, init: request?.init })
      if (!result.ok && result.error.code === 'no_git_repository' && !request?.init) {
        setNeedsInit(path)
        return null
      }
      return unwrap(result).repo
    },
    onSuccess: (repo) => {
      if (repo) {
        setNeedsInit(null)
        void queryClient.invalidateQueries({ queryKey: reposKey })
      }
    },
  })
  return {
    ...mutation,
    /** The plain folder the user picked, waiting for them to say whether to make it a repository. */
    needsInit,
    init: (path: string) => mutation.mutate({ path, init: true }),
    cancelInit: () => {
      setNeedsInit(null)
      mutation.reset()
    },
  }
}

/** Saves a repository's scripts and actions (an empty script clears it). */
export function useUpdateRepository() {
  const queryClient = useQueryClient()
  return useMutation<Repo, ProtocolError, CommandInput<'repos.update'>>({
    mutationFn: async (input) => unwrap(await window.api.invoke('repos.update', input)).repo,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: reposKey }),
  })
}

/** The text an action sends for a repository with `text` as its instructions (for the preview). */
export function usePromptPreview(id: string, key: RepoPromptKey, text: string, enabled: boolean) {
  return useQuery({
    queryKey: ['repos', 'promptPreview', id, key, text],
    enabled,
    queryFn: async () =>
      unwrap(await window.api.invoke('repos.promptPreview', { id, key, text })).text,
  })
}
