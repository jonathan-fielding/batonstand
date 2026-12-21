/**
 * Tells windows when the sidebar's data changed (the `sidebar.updated` stream). Bursts are
 * coalesced: listeners hear at most once per `delayMs`.
 */
export interface SidebarUpdates {
  notify(): void
  subscribe(listener: () => void): () => void
}

/** Database writes that change what the sidebar shows. */
export const SIDEBAR_WRITES = new Set([
  'addRepo',
  'updateRepo',
  'removeRepo',
  'createRepo',
  'updateChange',
  'createChange',
  'deleteEmptyChange',
  'detachWorkspace',
  'reorderChange',
  'addBreakingNotice',
  'clearBreakingNotice',
  'addChangeRefs',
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

/**
 * Fields of `updateWorkspace` and `updateSession` the sidebar doesn't show. A write that only
 * sets these (a harness session id, say) leaves it as it was.
 */
const HIDDEN_FIELDS: Record<string, ReadonlySet<string>> = {
  updateWorkspace: new Set(['initLogPath', 'setupLogPath', 'trackedFileCount', 'archive']),
  updateSession: new Set(['harnessSessionId', 'model', 'queuePaused', 'usageLimit']),
}

/** Whether a committed write changes what the sidebar shows. */
export function touchesSidebar(op: string, args?: unknown): boolean {
  if (!SIDEBAR_WRITES.has(op)) return false
  const hidden = HIDDEN_FIELDS[op]
  if (!hidden || typeof args !== 'object' || args === null) return true
  return Object.keys(args).some((key) => key !== 'id' && !hidden.has(key))
}

export function createSidebarUpdates(delayMs = 50): SidebarUpdates {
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
