import {
  type CommandInput,
  type GitHubStatus,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { keepSubscribed } from './subscribe.ts'

const accessKey = ['github', 'access'] as const

/** The GitHub account's status, live; undefined until the backend answers. */
export function useGitHubStatus(): GitHubStatus | undefined {
  const [status, setStatus] = useState<GitHubStatus>()
  const queryClient = useQueryClient()
  useEffect(
    () =>
      keepSubscribed((retry) =>
        window.api.subscribe(
          'github.status',
          {},
          {
            onItem: (next) => {
              setStatus(next)
              // A new account or source can reach different repositories.
              void queryClient.invalidateQueries({ queryKey: accessKey })
            },
            onEnd: () => retry(),
          },
        ),
      ),
    [queryClient],
  )
  return status
}

/** The added GitHub repositories and whether the app is installed on each. */
export function useGitHubAccess(enabled: boolean) {
  return useQuery({
    queryKey: accessKey,
    queryFn: async () => unwrap(await window.api.invoke('github.access', {})),
    enabled,
    retry: false,
  })
}

export function useGitHubActions() {
  const queryClient = useQueryClient()
  const recheckAccess = () => void queryClient.invalidateQueries({ queryKey: accessKey })
  return {
    /** Starts the device flow and opens GitHub's page for entering the code. */
    signIn: useMutation<void, ProtocolError>({
      mutationFn: async () => {
        const pending = unwrap(await window.api.invoke('github.signIn', {}))
        window.open(pending.verificationUri)
      },
    }),
    cancelSignIn: () => void window.api.invoke('github.cancelSignIn', {}),
    signOut: useMutation<void, ProtocolError>({
      mutationFn: async () => {
        unwrap(await window.api.invoke('github.signOut', {}))
      },
    }),
    useSource: useMutation<void, ProtocolError, CommandInput<'github.useSource'>['source']>({
      mutationFn: async (source) => {
        unwrap(await window.api.invoke('github.useSource', { source }))
      },
    }),
    saveToken: useMutation<string, ProtocolError, string>({
      mutationFn: async (token) =>
        unwrap(await window.api.invoke('github.saveToken', { token })).login,
    }),
    recheck: useMutation<GitHubStatus, ProtocolError>({
      mutationFn: async () => {
        const status = unwrap(await window.api.invoke('github.recheck', {}))
        recheckAccess()
        return status
      },
    }),
    recheckAccess,
  }
}
