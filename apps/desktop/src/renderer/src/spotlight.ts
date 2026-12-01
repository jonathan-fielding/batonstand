import { type ProtocolError, type SpotlightStatus, unwrap } from '@batonstand/protocol'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { keepSubscribed } from './subscribe.ts'

/** What Spotlight takes the run script's place as, among a repository's actions. */
export const SPOTLIGHT_ACTION = 'spotlight:testing'

/**
 * A repository's Spotlight, live; undefined until it's known, or for a repository that doesn't
 * use it (no id given).
 */
export function useSpotlight(repoId: string | undefined): SpotlightStatus | undefined {
  const [state, setState] = useState<{ repoId: string; status: SpotlightStatus }>()
  useEffect(() => {
    if (!repoId) return
    return keepSubscribed((retry) =>
      window.api.subscribe(
        'spotlight.watch',
        { repoId },
        {
          onItem: (status) => setState({ repoId, status }),
          onEnd: (error) => {
            if (error?.code !== 'not_found') retry()
          },
        },
      ),
    )
  }, [repoId])
  return repoId && state?.repoId === repoId ? state.status : undefined
}

export function useSpotlightActions(workspaceId: string, repoId: string | undefined) {
  const start = useMutation<void, ProtocolError>({
    mutationFn: async () => {
      unwrap(await window.api.invoke('spotlight.start', { workspaceId }))
    },
  })
  /** With `leave`, the repository's folder stays as it is now. */
  const stop = useMutation<void, ProtocolError, { leave?: boolean }>({
    mutationFn: async ({ leave }) => {
      if (!repoId) return
      unwrap(await window.api.invoke('spotlight.stop', { repoId, leave }))
    },
  })
  return { start, stop }
}
