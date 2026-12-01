import { create } from 'zustand'

/**
 * Which tool cards and thinking rows are open: collapsed by default, or all
 * open in "Don't collapse tool calls" mode (⌃O). A card the user opens or closes stays that way.
 */
interface ExpandedState {
  expandAll: boolean
  overrides: Record<string, boolean>
  setExpanded: (id: string, open: boolean) => void
  toggleExpandAll: () => void
}

export const useExpanded = create<ExpandedState>((set) => ({
  expandAll: false,
  overrides: {},
  setExpanded: (id, open) => set((state) => ({ overrides: { ...state.overrides, [id]: open } })),
  toggleExpandAll: () => set((state) => ({ expandAll: !state.expandAll, overrides: {} })),
}))

/** Whether a card is open, and a setter. `defaultOpen` cards (a plan) start open. */
export function useCardOpen(id: string, defaultOpen = false): [boolean, (open: boolean) => void] {
  const open = useExpanded((state) => state.overrides[id] ?? (defaultOpen || state.expandAll))
  const setExpanded = useExpanded((state) => state.setExpanded)
  return [open, (next) => setExpanded(id, next)]
}
