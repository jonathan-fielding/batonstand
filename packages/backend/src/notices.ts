import { randomUUID } from 'node:crypto'
import type { Notice } from '@batonstand/protocol'

/** Notices for the app's toasts: posted here, shown by whoever is watching. */
export function createNotices() {
  const listeners = new Set<(notice: Notice) => void>()
  return {
    post(notice: Omit<Notice, 'id'>) {
      const posted = { id: randomUUID(), ...notice }
      for (const listener of listeners) listener(posted)
    },
    watch(listener: (notice: Notice) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type Notices = ReturnType<typeof createNotices>
