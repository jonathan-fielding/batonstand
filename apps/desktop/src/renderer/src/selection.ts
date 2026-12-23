import { create } from 'zustand'

export type Selection =
  /** An overview of every workspace: the list, the board, or what they published. */
  | { kind: 'dashboard' | 'artifacts' | 'repositories'; id?: undefined }
  | { kind: 'repo' | 'workspace' | 'change'; id: string }
  /** An extension's page: `<package>/<page>`. */
  | { kind: 'extension'; id: string }
  /** Settings, on one of its pages. */
  | {
      kind: 'settings'
      id:
        | 'claude-code'
        | 'copilot'
        | 'chat'
        | 'notifications'
        | 'appearance'
        | 'plugins-find'
        | 'plugins-installed'
        | 'plugins-options'
        | 'git'
        | 'github'
        | 'shortcuts'
        | 'updates'
        | 'artifacts'
        | 'mcp'
        | 'environment'
        | 'advanced'
        | 'repositories'
    }
  | undefined

export type Page = NonNullable<Selection>

/** The pages gone back over, either way, up to this many. */
const REMEMBERED = 50

const same = (a: Selection, b: Selection) => a?.kind === b?.kind && a?.id === b?.id

/**
 * What the main area shows: the Dashboard (where the app starts), the Artifacts page, a
 * repository's settings, a workspace, or Settings; and where it has been, for Back and
 * Forward.
 */
export const useSelection = create<{
  selection: Selection
  back: Page[]
  forward: Page[]
  select(selection: Selection): void
  /** Back (-1) or forward (1), passing over pages that no longer exist. */
  go(direction: 1 | -1, exists: (page: Page) => boolean): void
}>()((set) => ({
  selection: { kind: 'dashboard' },
  back: [],
  forward: [],
  select: (selection) =>
    set(({ selection: from, back }) =>
      !from || same(from, selection)
        ? { selection }
        : { selection, back: [...back, from].slice(-REMEMBERED), forward: [] },
    ),
  go: (direction, exists) =>
    set((state) => {
      const from = direction === -1 ? [...state.back] : [...state.forward]
      const to = direction === -1 ? [...state.forward] : [...state.back]
      let next = from.pop()
      while (next && (!exists(next) || same(next, state.selection))) next = from.pop()
      if (!next) return state
      if (state.selection) to.push(state.selection)
      return direction === -1
        ? { selection: next, back: from, forward: to }
        : { selection: next, forward: from, back: to }
    }),
}))
