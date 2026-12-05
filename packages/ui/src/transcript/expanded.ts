import { create } from 'zustand'

/**
 * Which tool cards, thinking rows and folded work are open: collapsed by default, or all open
 * in "Don't collapse tool calls" mode (⌃O). One the user opens or closes stays that way.
 */
interface ExpandedState {
  expandAll: boolean
  overrides: Record<string, boolean>
  /** Held open to show what find in chat is on, whatever else says. */
  revealed: ReadonlySet<string>
  setExpanded: (id: string, open: boolean) => void
  /** Sets the mode; changing it forgets what was opened and closed one at a time. */
  setExpandAll: (expandAll: boolean) => void
  reveal: (ids: readonly string[]) => void
}

export const useExpanded = create<ExpandedState>((set) => ({
  expandAll: false,
  overrides: {},
  revealed: new Set<string>(),
  setExpanded: (id, open) =>
    set((state) => ({
      overrides: { ...state.overrides, [id]: open },
      revealed: new Set([...state.revealed].filter((other) => other !== id)),
    })),
  setExpandAll: (expandAll) =>
    set((state) =>
      state.expandAll === expandAll ? state : { expandAll, overrides: {}, revealed: new Set() },
    ),
  reveal: (ids) => set({ revealed: new Set(ids) }),
}))

/** Whether a card is open, and a setter. `defaultOpen` cards (a plan) start open. */
export function useCardOpen(id: string, defaultOpen = false): [boolean, (open: boolean) => void] {
  const open = useExpanded(
    (state) => state.revealed.has(id) || (state.overrides[id] ?? (defaultOpen || state.expandAll)),
  )
  const setExpanded = useExpanded((state) => state.setExpanded)
  return [open, (next) => setExpanded(id, next)]
}
