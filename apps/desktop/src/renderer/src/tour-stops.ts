import { create } from 'zustand'

/** One stop of the tour: what it points at (a selector; none, the middle of the window) and says. */
export interface TourStop {
  target?: string
  title: string
  text: string
}

export const TOUR_STOPS: TourStop[] = [
  {
    target: 'nav[aria-label="Repositories"]',
    title: 'Your repositories and workspaces',
    text: 'Every repository you add is here with its workspaces under it. The + beside a repository makes another workspace, and ⌘N does too.',
  },
  {
    target: '.ProseMirror',
    title: 'Ask your agent',
    text: 'Write what you want done here. It works in this workspace’s own copy of the repository, so other workspaces carry on undisturbed.',
  },
  {
    target: '[data-tour="git"]',
    title: 'What it changed',
    text: 'Changed files show up here as they happen. Review them, leave comments for the agent, then commit and open a pull request.',
  },
  {
    target: '[data-tour="new-change"]',
    title: 'Work across repositories',
    text: 'When one goal spans several repositories, make it a change: an agent in each, shared notes, and linked pull requests. Use the arrow beside New, then Change…. The sidebar can group workspaces by change.',
  },
  {
    target: 'section[aria-label="Terminals"]',
    title: 'A terminal in the workspace',
    text: 'Run your app or tests in the workspace’s folder. ⌘J takes you here.',
  },
  {
    title: 'Everything else is one search away',
    text: '⌘K opens the command palette, which can do anything the menus can. “Restart onboarding” in it, or Help → Welcome to Batonstand…, shows the introduction again.',
  },
]

interface TourState {
  step: number | undefined
  start: () => void
  go: (step: number) => void
  stop: () => void
}

/** The tour of the main screen, shown after the first workspace is made. */
export const useTour = create<TourState>((set) => ({
  step: undefined,
  start: () => set({ step: 0 }),
  go: (step) => set({ step }),
  stop: () => set({ step: undefined }),
}))
