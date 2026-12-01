import { create } from 'zustand'

/** The command palette's tabs. Projects arrive with multi-repo projects. */
export const PALETTE_TABS = ['all', 'workspaces', 'actions', 'settings'] as const
export type PaletteTab = (typeof PALETTE_TABS)[number]

export type Overlay = 'palette' | 'quick-open' | 'search'

/** Which search dialog is up, if any: one at a time. */
export const useOverlay = create<{
  overlay: Overlay | null
  open(overlay: Overlay): void
  close(): void
}>()((set) => ({
  overlay: null,
  open: (overlay) => set({ overlay }),
  close: () => set({ overlay: null }),
}))
