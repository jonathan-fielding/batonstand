import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_FILTERS, type HomeFilters } from './home-model.ts'

/** What a row of Home shows beside a workspace's name and branch. */
export const HOME_FIELDS = {
  repository: 'Repository',
  repositoryIcon: 'Repository icon',
  lineChanges: 'Lines added and removed',
  lastActive: 'Last active',
}
export type HomeField = keyof typeof HOME_FIELDS

/** How Home and the Dashboard were left, remembered across restarts. */
export const useHomeView = create<
  HomeFilters & {
    fields: Record<HomeField, boolean>
    /** The Dashboard's repository; null for all. */
    board: string | null
    set(
      view: Partial<HomeFilters & { fields: Record<HomeField, boolean>; board: string | null }>,
    ): void
  }
>()(
  persist(
    (set) => ({
      ...DEFAULT_FILTERS,
      fields: { repository: true, repositoryIcon: false, lineChanges: true, lastActive: true },
      board: null,
      set: (view) => set(view),
    }),
    { name: 'batonstand.home-view', version: 1 },
  ),
)
