import type { FileAttachment } from '@batonstand/protocol'
import type { ModelChoice } from '@batonstand/ui/composer'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * Composer drafts and the model choices the user made, per session. A workspace without a session
 * yet keys them as `workspace:<id>` until its first message creates one. Kept in local storage,
 * so they survive a restart.
 */
interface ComposerState {
  drafts: Record<string, string>
  choices: Record<string, ModelChoice>
  /** Files attached to each next message, already saved in the workspace. */
  files: Record<string, FileAttachment[]>
  addFile: (key: string, file: FileAttachment) => void
  /** Takes files off a message (they were removed, or sent with it). */
  removeFiles: (key: string, paths: readonly string[]) => void
  /** Review comment threads waiting to be sent with each next message. */
  reviews: Record<string, string[]>
  attachReviews: (key: string, threadIds: readonly string[]) => void
  /** Takes threads off every waiting message (they were sent, resolved or deleted). */
  detachReviews: (threadIds: readonly string[]) => void
  setDraft: (key: string, text: string) => void
  setChoice: (key: string, choice: ModelChoice) => void
  /** Forgets a key's choice: it starts again from what new chats start with. */
  clearChoice: (key: string) => void
  /**
   * A message went from `from` to a session (which it may have created): the chat keeps the
   * choice made for it, or else what the message was sent with.
   */
  promote: (from: string, sessionId: string, sent?: ModelChoice) => void
}

export const useComposerState = create<ComposerState>()(
  persist(
    (set) => ({
      drafts: {},
      choices: {},
      files: {},
      addFile: (key, file) =>
        set((state) => ({
          files: { ...state.files, [key]: [...(state.files[key] ?? []), file] },
        })),
      removeFiles: (key, paths) =>
        set((state) => {
          const { [key]: mine = [], ...files } = state.files
          const left = mine.filter((file) => !paths.includes(file.path))
          return { files: left.length > 0 ? { ...files, [key]: left } : files }
        }),
      reviews: {},
      attachReviews: (key, threadIds) =>
        set((state) => ({
          reviews: {
            ...state.reviews,
            [key]: [...new Set([...(state.reviews[key] ?? []), ...threadIds])],
          },
        })),
      detachReviews: (threadIds) =>
        set((state) => ({
          reviews: Object.fromEntries(
            Object.entries(state.reviews).flatMap(([key, ids]) => {
              const left = ids.filter((id) => !threadIds.includes(id))
              return left.length > 0 ? [[key, left]] : []
            }),
          ),
        })),
      setDraft: (key, text) =>
        set((state) => {
          const drafts = { ...state.drafts }
          if (text.trim()) drafts[key] = text
          else delete drafts[key]
          return { drafts }
        }),
      setChoice: (key, choice) =>
        set((state) => ({ choices: { ...state.choices, [key]: choice } })),
      clearChoice: (key) =>
        set((state) => {
          const { [key]: _, ...choices } = state.choices
          return { choices }
        }),
      promote: (from, sessionId, sent) =>
        set((state) => {
          const { [from]: chosen, ...choices } = state.choices
          const kept = chosen ?? state.choices[sessionId] ?? sent
          const mine = kept ? { ...choices, [sessionId]: kept } : choices
          if (from === sessionId) return { choices: mine }
          const { [from]: _draft, ...drafts } = state.drafts
          const { [from]: waiting, ...reviews } = state.reviews
          const { [from]: attached, ...files } = state.files
          return {
            files: attached ? { ...files, [sessionId]: attached } : files,
            choices: mine,
            drafts,
            reviews: waiting ? { ...reviews, [sessionId]: waiting } : reviews,
          }
        }),
    }),
    {
      name: 'batonstand.composer',
      version: 2,
      // Version 1 carried the last pick into new chats, and the New workspace dialog kept its
      // own: both now start from Settings.
      migrate: (stored) => {
        const { lastChoice: _, ...state } = stored as ComposerState & { lastChoice?: unknown }
        const { 'new-workspace': _dialog, ...choices } = state.choices ?? {}
        return { ...state, choices }
      },
    },
  ),
)

/**
 * Bumped to show a draft set from outside the editor (a rewound message, a review prompt to
 * edit): the composer starts again from the stored draft. Not kept across restarts.
 */
export const useDraftReloads = create<{
  versions: Record<string, number>
  reload(key: string): void
}>()((set) => ({
  versions: {},
  reload: (key) =>
    set((state) => ({
      versions: { ...state.versions, [key]: (state.versions[key] ?? 0) + 1 },
    })),
}))

/** The menu asking for the message box, its model picker or find, once the chat is on screen. */
export const useComposerRequests = create<{
  focus: boolean
  picker: boolean
  find: boolean
  ask(what: 'focus' | 'picker' | 'find'): void
  done(what: 'focus' | 'picker' | 'find'): void
}>()((set) => ({
  focus: false,
  picker: false,
  find: false,
  ask: (what) => set({ [what]: true }),
  done: (what) => set({ [what]: false }),
}))
