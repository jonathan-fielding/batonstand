import {
  type DiffList,
  type ProtocolError,
  type ReviewThread,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import type { DiffSelection } from '@batonstand/ui/diff'
import type { ThreadActions } from '@batonstand/ui/review'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { composerKey, useChats } from './chats.ts'
import { useComposerState } from './composer-state.ts'

/** A comment being written, kept while the user looks elsewhere. */
export interface CommentDraft {
  selection: DiffSelection
  /** The diff it was started on: its lines are read from there. */
  base: string
  tree: string
  oldPath?: string
  body: string
}

export const draftKey = (workspaceId: string, path: string) => `${workspaceId}:${path}`

export const useCommentDrafts = create<{
  drafts: Record<string, CommentDraft>
  set(key: string, draft: CommentDraft | undefined): void
}>()((set) => ({
  drafts: {},
  set: (key, draft) =>
    set((state) => {
      const { [key]: _, ...drafts } = state.drafts
      return { drafts: draft ? { ...drafts, [key]: draft } : drafts }
    }),
}))

/** ⌥⌘J and ⌥⌘K step through the comments; the diff then scrolls to the one chosen. */
export const useReviewNavigation = create<{
  /** The last step asked for: its direction, and a number that goes up each time. */
  request: { direction: 1 | -1; number: number }
  /** The thread last stepped to, per workspace. */
  current: Record<string, string>
  /** A thread the diff still has to scroll to. */
  reveal: string | undefined
  step(direction: 1 | -1): void
  goTo(workspaceId: string, threadId: string): void
  revealed(): void
}>()((set) => ({
  request: { direction: 1, number: 0 },
  current: {},
  reveal: undefined,
  step: (direction) => set((s) => ({ request: { direction, number: s.request.number + 1 } })),
  goTo: (workspaceId, threadId) =>
    set((s) => ({ current: { ...s.current, [workspaceId]: threadId }, reveal: threadId })),
  revealed: () => set({ reveal: undefined }),
}))

/** The order comments are listed and stepped through: by file, then line. */
export const byPlace = (a: ReviewThread, b: ReviewThread) =>
  a.path.localeCompare(b.path) || (a.location ?? a).startLine - (b.location ?? b).startLine

/** Not yet given to the agent as it reads now. */
export const unsent = (thread: ReviewThread) =>
  !thread.resolved && thread.comments.some((comment) => !comment.sent)

const reviewsKey = (workspaceId: string) => ['reviews', workspaceId] as const

/** A workspace's comment threads, placed on the diff that's listed. */
export function useReviews(workspace: Workspace, list: DiffList | undefined) {
  return useQuery<ReviewThread[], ProtocolError>({
    queryKey: [...reviewsKey(workspace.id), list?.base, list?.tree],
    queryFn: async () =>
      unwrap(
        await window.api.invoke('reviews.list', {
          workspaceId: workspace.id,
          base: list?.base ?? '',
          tree: list?.tree ?? '',
        }),
      ).threads.sort(byPlace),
    enabled: list !== undefined,
    // The comments stay up while they're placed against a newer diff.
    placeholderData: keepPreviousData,
    retry: false,
  })
}

/** Changes to comments; each reloads the workspace's threads. */
export function useReviewActions(workspaceId: string) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: reviewsKey(workspaceId) })
  const change = useMutation<void, ProtocolError, () => Promise<void>>({
    mutationFn: (run) => run(),
    onSuccess: refresh,
  })
  const detach = useComposerState((s) => s.detachReviews)
  const run = (call: () => Promise<void>) => change.mutateAsync(call)

  return {
    error: change.error,
    add: (path: string, { selection, base, tree, oldPath, body }: CommentDraft) =>
      run(async () => {
        unwrap(
          await window.api.invoke('reviews.add', {
            workspaceId,
            base,
            tree,
            path,
            oldPath,
            ...selection,
            body,
          }),
        )
      }),
    reply: (threadId: string, body: string) =>
      run(async () => {
        unwrap(await window.api.invoke('reviews.reply', { threadId, body }))
      }),
    edit: (commentId: string, body: string) =>
      run(async () => {
        unwrap(await window.api.invoke('reviews.edit', { commentId, body }))
      }),
    delete: (commentId: string) =>
      void run(async () => {
        unwrap(await window.api.invoke('reviews.delete', { commentId }))
        // A thread's first comment shares its id.
        detach([commentId])
      }).catch(() => {}),
    resolve: (threadId: string, resolved: boolean) =>
      void run(async () => {
        unwrap(await window.api.invoke('reviews.resolve', { threadId, resolved }))
        if (resolved) detach([threadId])
      }).catch(() => {}),
    apply: (threadId: string, commentId: string, index: number) =>
      void run(async () => {
        unwrap(await window.api.invoke('reviews.applySuggestion', { commentId, index }))
        // It's resolved now.
        detach([threadId])
      }).catch(() => {}),
  }
}

/** The threads waiting to go with the workspace's next message, and adding to them. */
export function useAttachedReviews(workspaceId: string) {
  const key = composerKey(workspaceId, useChats(workspaceId).active)
  const attached = useComposerState((s) => s.reviews[key])
  const attach = useComposerState((s) => s.attachReviews)
  return {
    attached: attached ?? [],
    attach: (threadIds: readonly string[]) => attach(key, threadIds),
  }
}

/** What a thread's card can do. `canApply`: the files may be changed now. */
export function useThreadActions(workspaceId: string, { canApply }: { canApply: boolean }) {
  const actions = useReviewActions(workspaceId)
  const { attached, attach } = useAttachedReviews(workspaceId)
  const forThread = (thread: ReviewThread): ThreadActions => ({
    onReply: (body) => actions.reply(thread.id, body),
    onEdit: actions.edit,
    onDelete: actions.delete,
    onResolve: (resolved) => actions.resolve(thread.id, resolved),
    ...(canApply && {
      onApply: (commentId, index) => actions.apply(thread.id, commentId, index),
    }),
    onAttach: () => attach([thread.id]),
    attached: attached.includes(thread.id),
  })
  return { ...actions, forThread }
}
