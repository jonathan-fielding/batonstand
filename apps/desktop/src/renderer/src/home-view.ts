import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** How the Dashboard was left, remembered across restarts. */
export const useHomeView = create<{
  /** The Dashboard's repository; null for all. */
  board: string | null
  set(view: { board: string | null }): void
}>()(
  persist(
    (set) => ({
      board: null,
      set: (view) => set(view),
    }),
    // The name it was saved under when Home shared it.
    { name: 'batonstand.home-view', version: 1 },
  ),
)
