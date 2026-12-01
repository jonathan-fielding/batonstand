import { create } from 'zustand'

/** Requests to archive or restore a workspace, from the sidebar, the menu or its page. */
export const useArchiveRequests = create<{
  archiving: string | null
  restoring: string | null
  archive(workspaceId: string): void
  restore(workspaceId: string): void
  done(kind: 'archiving' | 'restoring'): void
}>()((set) => ({
  archiving: null,
  restoring: null,
  // One at a time: a request made while one is open waits for nothing and is dropped.
  archive: (archiving) => set((state) => (state.archiving ? state : { archiving })),
  restore: (restoring) => set((state) => (state.restoring ? state : { restoring })),
  done: (kind) => set({ [kind]: null }),
}))
