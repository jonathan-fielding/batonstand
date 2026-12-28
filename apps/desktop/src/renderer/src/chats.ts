import {
  type AgentType,
  type ProtocolError,
  type Session,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import type { ModelChoice } from '@batonstand/ui/composer'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useComposerState, useDraftReloads } from './composer-state.ts'
import { useCenterTabs } from './diffs.ts'
import { useSelection } from './selection.ts'
import { useSessionFeeds } from './session-stream.ts'
import { useSessions } from './sessions.ts'
import { nextAttention } from './sidebar-model.ts'

/** Which chat each workspace shows, remembered between runs. */
export const useActiveChats = create<{
  active: Record<string, string>
  activate(workspaceId: string, sessionId: string): void
}>()(
  persist(
    (set) => ({
      active: {},
      activate: (workspaceId, sessionId) =>
        set((state) => ({ active: { ...state.active, [workspaceId]: sessionId } })),
    }),
    { name: 'batonstand.chats', version: 1 },
  ),
)

/** The chat shown: the one chosen while it's open, else the first open one. */
export function activeChat(open: readonly Session[], chosen: string | undefined) {
  return open.find((chat) => chat.id === chosen) ?? open[0]
}

/** A workspace's chats: the open ones (its tabs), the one on screen and the closed ones. */
export function useChats(workspaceId: string) {
  const sessions = useSessions(workspaceId)
  const chosen = useActiveChats((state) => state.active[workspaceId])
  const open = sessions.data?.filter((chat) => chat.closedAt === null) ?? []
  const closed = sessions.data?.filter((chat) => chat.closedAt !== null) ?? []
  return { open, closed, active: activeChat(open, chosen) }
}

/** Under which key a chat's draft, attachments and model choice are kept. */
export const composerKey = (workspaceId: string, session: Session | undefined) =>
  session?.id ?? `workspace:${workspaceId}`

/** Whether closing a chat would lose nothing the user typed or attached. */
function nothingTyped(sessionId: string) {
  const { drafts, files, reviews } = useComposerState.getState()
  return !drafts[sessionId] && !files[sessionId] && !reviews[sessionId]
}

/** Opening, closing, reopening and forking chat tabs. */
export function useChatActions(workspaceId: string) {
  const queryClient = useQueryClient()
  const { open, closed, active } = useChats(workspaceId)
  const run = useMutation<void, ProtocolError, () => Promise<void>>({
    mutationFn: (action) => action(),
  })
  /** The list again, before switching to a chat it doesn't hold yet. */
  const reload = () => queryClient.invalidateQueries({ queryKey: ['sessions', workspaceId] })
  const select = (sessionId: string) => {
    useActiveChats.getState().activate(workspaceId, sessionId)
    useCenterTabs.getState().show(workspaceId, 'chat')
  }
  /** Switches to a chat that just appeared, with the keyboard in its message box. */
  const arrive = async (sessionId: string) => {
    await reload()
    useDraftReloads.getState().reload(sessionId)
    select(sessionId)
  }

  /** Moves this chat's conversation to a new chat with the other agent, as a summary or in full. */
  const handOff = useMutation<
    void,
    ProtocolError,
    {
      sessionId: string
      agent: AgentType
      kind: 'summary' | 'transcript'
      choice: ModelChoice
    }
  >({
    mutationFn: async ({ sessionId, agent, kind, choice }) => {
      const { session, file } = unwrap(
        await window.api.invoke('sessions.handOff', {
          sessionId,
          agent,
          kind,
          model: choice.model,
        }),
      )
      const composer = useComposerState.getState()
      const { drafts, files, reviews } = composer
      const draft = drafts[sessionId]
      if (draft) {
        composer.setDraft(session.id, draft)
        composer.setDraft(sessionId, '')
      }
      composer.setChoice(session.id, choice)
      for (const attached of files[sessionId] ?? []) composer.addFile(session.id, attached)
      composer.attachReviews(session.id, reviews[sessionId] ?? [])
      composer.addFile(session.id, file)
      await arrive(session.id)
    },
  })

  return {
    error: run.error,
    handOff,
    select,
    newChat: (options?: { agent: AgentType; choice: ModelChoice; draftFrom: string }) =>
      run.mutate(async () => {
        const create = async (agent?: AgentType) =>
          unwrap(await window.api.invoke('sessions.create', { workspaceId, agent })).session
        // With no chat yet, the "Chat" tab already shows as one: it becomes a chat, keeping
        // what's in its message box, and the new chat opens beside it. Asked of the backend, not
        // the list here: while that is still loading it is empty, though a chat may exist.
        const listed = unwrap(await window.api.invoke('sessions.list', { workspaceId })).sessions
        if (!listed.some((chat) => chat.closedAt === null)) {
          const first = await create()
          const from = composerKey(workspaceId, undefined)
          const { drafts, setDraft, promote } = useComposerState.getState()
          if (drafts[from]) setDraft(first.id, drafts[from])
          promote(from, first.id)
        }
        const made = await create(options?.agent)
        if (options) {
          // The message being typed moves to the new chat, with the model that was picked.
          const { drafts, setDraft, setChoice } = useComposerState.getState()
          const text = drafts[options.draftFrom]
          if (text) {
            setDraft(made.id, text)
            setDraft(options.draftFrom, '')
          }
          setChoice(made.id, options.choice)
        }
        await arrive(made.id)
      }),
    close: (sessionId: string) =>
      run.mutate(async () => {
        // Its neighbour takes its place: the one after, or else the one before.
        if (active?.id === sessionId) {
          const at = open.findIndex((chat) => chat.id === sessionId)
          const next = open[at + 1] ?? open[at - 1]
          if (next) useActiveChats.getState().activate(workspaceId, next.id)
        }
        const discard = nothingTyped(sessionId)
        unwrap(await window.api.invoke('sessions.close', { sessionId, discard }))
        await reload()
        useSessionFeeds.getState().evict(sessionId)
      }),
    /** ⇧⌘T: the chat closed last. */
    reopen: () => {
      const [last] = [...closed].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      if (!last) return
      run.mutate(async () => {
        unwrap(await window.api.invoke('sessions.reopen', { sessionId: last.id }))
        await arrive(last.id)
      })
    },
    /** A new chat that starts from this one's transcript, with what was being typed. */
    fork: (sessionId: string, turnId?: string) =>
      run.mutate(async () => {
        const { session, file } = unwrap(
          await window.api.invoke('sessions.fork', { sessionId, turnId }),
        )
        const composer = useComposerState.getState()
        const { drafts, files, reviews, choices } = composer
        const draft = drafts[sessionId]
        if (draft) composer.setDraft(session.id, draft)
        const choice = choices[sessionId]
        if (choice) composer.setChoice(session.id, choice)
        for (const attached of files[sessionId] ?? []) composer.addFile(session.id, attached)
        composer.attachReviews(session.id, reviews[sessionId] ?? [])
        composer.addFile(session.id, file)
        await arrive(session.id)
      }),
  }
}

/** The chat of a workspace that needs the user: one waiting, or else one with a new reply. */
async function chatNeedingAttention(workspaceId: string, except?: string) {
  const listed = await window.api.invoke('sessions.list', { workspaceId })
  if (!listed.ok) return undefined
  const others = listed.value.sessions.filter(
    (chat) => chat.closedAt === null && chat.id !== except,
  )
  return (
    others.find((chat) => chat.status === 'waiting_for_user') ?? others.find((chat) => chat.unread)
  )
}

/** ⌥⌘L: another chat of this workspace that needs attention, or else the next workspace's. */
export async function openNextAttention(
  workspaces: readonly Workspace[] | undefined,
  selected: string | undefined,
) {
  const open = (workspaceId: string, sessionId: string | undefined) => {
    if (sessionId) useActiveChats.getState().activate(workspaceId, sessionId)
    useSelection.getState().select({ kind: 'workspace', id: workspaceId })
    useCenterTabs.getState().show(workspaceId, 'chat')
  }
  if (selected) {
    const listed = await window.api.invoke('sessions.list', { workspaceId: selected })
    const chats = listed.ok ? listed.value.sessions.filter((chat) => chat.closedAt === null) : []
    const shown = activeChat(chats, useActiveChats.getState().active[selected])
    const here = await chatNeedingAttention(selected, shown?.id)
    if (here) return open(selected, here.id)
  }
  const next = nextAttention(workspaces ?? [], selected)
  if (next) open(next.id, (await chatNeedingAttention(next.id))?.id)
}
