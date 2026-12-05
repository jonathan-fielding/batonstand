/**
 * Tells windows when the sidebar's data changed (the `workspaces.changes` stream). Bursts are
 * coalesced: listeners hear at most once per `delayMs`.
 */
export interface Changes {
  notify(): void
  subscribe(listener: () => void): () => void
}

/** Database writes that change what the sidebar shows. */
export const SIDEBAR_WRITES = new Set([
  'addRepo',
  'updateRepo',
  'removeRepo',
  'createRepo',
  'createWorkspace',
  'insertWorkspace',
  'updateWorkspace',
  'unarchiveWorkspace',
  'createSession',
  'updateSession',
  'deleteSession',
  'createSection',
  'updateSection',
  'deleteSection',
  'createGroup',
  'updateGroup',
  'deleteGroup',
  'placeRepo',
  'publishArtifact',
  'deleteArtifact',
])

export function createChanges(delayMs = 50): Changes {
  const listeners = new Set<() => void>()
  let timer: NodeJS.Timeout | undefined
  return {
    notify() {
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        for (const listener of listeners) listener()
      }, delayMs)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
