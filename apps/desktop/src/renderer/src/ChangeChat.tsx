import { type AgentType, chatChoice, isAgentType, type Session, unwrap } from '@batonstand/protocol'
import { Composer, type ModelChoice } from '@batonstand/ui/composer'
import { ApprovalCard, Transcript } from '@batonstand/ui/transcript'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useRef, useState } from 'react'
import { useCommands } from './commands.ts'
import { useComposerState } from './composer-state.ts'
import { useFollowNewest } from './follow-newest.ts'
import { useSessionFeed, useSessionStream } from './session-stream.ts'
import { useInterrupt, useResolveApproval } from './sessions.ts'
import { useNewChatChoice } from './settings.ts'

/** The chats of a change: its coordinator, and any others made to ask about the whole of it. */
export function ChangeChats({
  changeId,
  targets,
  overview,
}: {
  changeId: string
  targets: { id: string; name: string }[]
  /** The change's overview: the first tab, before its chats. */
  overview: ReactNode
}) {
  const queryClient = useQueryClient()
  const key = ['changes', 'chats', changeId]
  // The coordinator is made on first look; the other chats are listed once it is.
  const coordinator = useQuery({
    queryKey: ['changes', 'coordinator', changeId],
    queryFn: async () => unwrap(await window.api.invoke('changes.coordinator', { id: changeId })),
    staleTime: Number.POSITIVE_INFINITY,
  })
  const chats = useQuery({
    queryKey: key,
    enabled: coordinator.data !== undefined,
    queryFn: async () =>
      unwrap(await window.api.invoke('changes.chats', { id: changeId })).sessions,
  })
  // The Overview tab is first and showing; the coordinator is the chat with no id.
  const [picked, setPicked] = useState<string>(OVERVIEW)
  const add = useMutation<Session, Error>({
    mutationFn: async () =>
      unwrap(await window.api.invoke('changes.createChat', { changeId })).session,
    onSuccess: (session) => {
      void queryClient.invalidateQueries({ queryKey: key })
      setPicked(session.id)
    },
  })
  const close = useMutation<void, Error, string>({
    mutationFn: async (sessionId) => {
      unwrap(await window.api.invoke('sessions.close', { sessionId }))
    },
    onSuccess: () => {
      setPicked('')
      void queryClient.invalidateQueries({ queryKey: key })
    },
  })
  const list = (chats.data ?? []).filter((c) => c.id !== coordinator.data?.session.id)
  // Ctrl+Tab walks the tabs, the coordinator first.
  useCommands((command) => {
    if (command !== 'next-tab' && command !== 'previous-tab') return
    if (document.querySelector('dialog[open]')) return
    const ids = [OVERVIEW, '', ...list.map((c) => c.id)]
    const at = Math.max(0, ids.indexOf(picked))
    setPicked(ids[(at + (command === 'next-tab' ? 1 : -1) + ids.length) % ids.length] ?? OVERVIEW)
  })
  const current = list.find((c) => c.id === picked)
  const onOverview = picked === OVERVIEW
  const tab =
    'rounded-md px-2 py-1 text-fg-muted hover:bg-fg/5 aria-selected:bg-fg/10 aria-selected:text-fg'
  return (
    <>
      <div
        role="tablist"
        aria-label="Chats of this change"
        className="flex flex-wrap items-center gap-1 border-b border-border px-6 pb-2 text-sm"
      >
        <button
          type="button"
          role="tab"
          aria-selected={onOverview}
          className={tab}
          onClick={() => setPicked(OVERVIEW)}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!onOverview && !current}
          className={tab}
          onClick={() => setPicked('')}
        >
          Coordinator
        </button>
        {list.map((c, n) => (
          <span
            key={c.id}
            className={`flex items-center rounded-md ${c.id === current?.id ? 'bg-fg/10' : ''}`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={c.id === current?.id}
              className="rounded-md px-2 py-1 text-fg-muted hover:bg-fg/5 aria-selected:text-fg"
              onClick={() => setPicked(c.id)}
            >
              {c.title ?? `Chat ${n + 1}`}
            </button>
            <button
              type="button"
              aria-label="Close chat"
              onClick={() => close.mutate(c.id)}
              className="rounded px-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
            >
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          aria-label="New chat in this change"
          title="New chat with this change’s context"
          className={tab}
          disabled={add.isPending}
          onClick={() => add.mutate()}
        >
          +
        </button>
      </div>
      {onOverview ? (
        <div className="min-h-0 flex-1 overflow-y-auto">{overview}</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-6 pb-4">
          <ChangeChat
            key={current?.id ?? 'coordinator'}
            changeId={changeId}
            targets={targets}
            chat={current}
          />
        </div>
      )}
    </>
  )
}

/** The tab for the overview, which is no chat. */
const OVERVIEW = 'overview'

/**
 * A chat about a whole change: its coordinator, which reads every workspace and messages their
 * agents. It shows as any chat does, but belongs to no workspace, so has no files to attach.
 */
export function ChangeChat({
  changeId,
  targets = [],
  chat,
}: {
  changeId: string
  /** One of its other chats, instead of the coordinator. */
  chat?: Session
  /** The change's workspaces, which a message can go to instead of the coordinator. */
  targets?: { id: string; name: string }[]
}) {
  const coordinator = useQuery({
    queryKey: ['changes', 'coordinator', changeId],
    queryFn: async () => unwrap(await window.api.invoke('changes.coordinator', { id: changeId })),
    staleTime: Number.POSITIVE_INFINITY,
    enabled: chat === undefined,
  })
  const session = chat ?? coordinator.data?.session
  if (coordinator.error) {
    return (
      <p role="alert" className="text-sm text-danger">
        {coordinator.error.message}
      </p>
    )
  }
  if (!session) return <p className="text-sm text-fg-muted">Starting the coordinator…</p>
  return (
    <Chat
      key={session.id}
      session={session}
      targets={targets}
      changeId={changeId}
      coordinator={chat === undefined}
    />
  )
}

/** What each workspace's agent said last, labelled with its repository. */
function Replies({ changeId }: { changeId: string }) {
  const replies = useQuery({
    queryKey: ['changes', 'replies', changeId],
    queryFn: async () =>
      unwrap(await window.api.invoke('changes.replies', { id: changeId })).replies,
    refetchInterval: 5000,
  })
  const said = (replies.data ?? []).filter((r) => r.text)
  if (said.length === 0) return null
  return (
    <ul
      aria-label="Latest from each agent"
      className="flex flex-col divide-y divide-border rounded-lg border border-border bg-bg-elevated text-xs"
    >
      {said.map((r) => (
        <li key={r.workspaceId} className="flex items-baseline gap-3 px-3 py-1.5">
          <b className="w-20 shrink-0 truncate font-medium">{r.repo}</b>
          <span className="line-clamp-1 min-w-0 flex-1 text-fg-muted">{r.text}</span>
        </li>
      ))}
    </ul>
  )
}

/** Things worth asking a change's coordinator first. */
const SUGGESTIONS = [
  'Plan the work across the repositories so each part can ship on its own.',
  'Summarize where each workspace stands and what is left.',
  'Check how the parts fit together and flag anything that could break if released in a different order.',
]

function Chat({
  session,
  targets,
  changeId,
  coordinator,
}: {
  session: Session
  targets: { id: string; name: string }[]
  changeId: string
  coordinator: boolean
}) {
  /** Who the next message is for: the coordinator, or one workspace's agent. */
  const [to, setTo] = useState('')
  useSessionStream(session.id)
  const feed = useSessionFeed(session.id)
  const interrupt = useInterrupt()
  const resolve = useResolveApproval()
  const newest = useFollowNewest()
  const transcript = useRef<HTMLElement | null>(null)
  const agent: AgentType = isAgentType(session.agentType) ? session.agentType : 'claude'
  const forNew = useNewChatChoice(agent)
  const picked = useComposerState((state) => state.choices[session.id])
  const choice: ModelChoice = picked ?? chatChoice(feed.events, session.model, forNew)
  const { setDraft, setChoice } = useComposerState.getState()
  const running = feed.status === 'running' || feed.status === 'waiting_for_user'
  const [error, setError] = useState<string>()
  const send = useMutation<void, Error, string>({
    mutationFn: async (message) => {
      if (to) {
        // Straight to that workspace's own chat, as the coordinator would send it.
        const listed = unwrap(
          await window.api.invoke('sessions.list', { workspaceId: to }),
        ).sessions
        const chat =
          listed.find((s) => s.closedAt === null) ??
          unwrap(await window.api.invoke('sessions.create', { workspaceId: to })).session
        unwrap(await window.api.invoke('sessions.send', { sessionId: chat.id, message, ...choice }))
        return
      }
      const result = await window.api.invoke('sessions.send', {
        sessionId: session.id,
        message,
        ...choice,
      })
      unwrap(result)
    },
    onError: (e) => setError(e.message),
    onSuccess: () => setError(undefined),
  })
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="change-chat">
      {!coordinator && (
        <p className="border-b border-border py-2 text-xs text-fg-muted">
          Has the context of this change: the shared notes, the diffs in all its workspaces and the
          coordinator’s chat. Nothing you say here goes to the agents.
        </p>
      )}
      <section
        ref={(element) => {
          transcript.current = element
          return newest.ref(element)
        }}
        aria-label="Coordinator transcript"
        data-testid="transcript"
        data-status={feed.status}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to be reachable
        tabIndex={0}
        className="flex min-h-48 flex-1 flex-col overflow-y-auto pt-3 select-text"
      >
        {feed.events.length === 0 ? (
          <div className="m-auto flex max-w-xl flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-fg-muted">
              {coordinator
                ? 'Say something to start. The coordinator sees every workspace of this change: ask it to plan the work, check how the parts fit, or tell an agent something.'
                : 'Ask about the change as a whole, for example “what is left before we can open the pull requests?”'}
            </p>
            {coordinator && (
              <ul className="flex flex-wrap justify-center gap-1.5" aria-label="Suggestions">
                {SUGGESTIONS.map((text) => (
                  <li key={text}>
                    <button
                      type="button"
                      disabled={send.isPending}
                      onClick={() => send.mutate(text)}
                      className="rounded-full border border-border px-3 py-1 text-xs text-fg-muted hover:border-accent hover:text-accent"
                    >
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <Transcript events={feed.events} forkShortcut="" />
        )}
      </section>
      {coordinator && <Replies changeId={changeId} />}
      {feed.approvals.map((request) => (
        <ApprovalCard
          key={request.requestId}
          request={request}
          onRespond={(response) =>
            resolve.mutate({ sessionId: session.id, requestId: request.requestId, response })
          }
        />
      ))}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {coordinator && targets.length > 0 && (
        <fieldset className="flex flex-wrap items-center gap-1 text-xs">
          <legend className="sr-only">Send to</legend>
          <span className="text-fg-muted" aria-hidden>
            To:
          </span>
          {[
            { id: '', name: 'Coordinator' },
            ...targets.map((t) => ({ id: t.id, name: `${t.name}’s agent` })),
          ].map((who) => (
            <button
              key={who.id || 'coordinator'}
              type="button"
              aria-pressed={to === who.id}
              onClick={() => setTo(who.id)}
              className="rounded-full border border-border px-2 py-px text-fg-muted hover:bg-fg/5 aria-pressed:border-accent aria-pressed:text-accent"
            >
              {who.name}
            </button>
          ))}
        </fieldset>
      )}
      <Composer
        initialDraft={useComposerState.getState().drafts[session.id] ?? ''}
        onDraftChange={(text) => setDraft(session.id, text)}
        placeholder={to ? 'Message that agent…' : 'Ask the coordinator…'}
        running={running}
        onStop={() => interrupt.mutate(session.id)}
        choice={choice}
        onChoiceChange={(next) => setChoice(session.id, next)}
        agent={agent}
        onSubmit={async (message) => {
          newest.toEnd()
          try {
            await send.mutateAsync(message)
            setDraft(session.id, '')
            return true
          } catch {
            return false
          }
        }}
      />
    </div>
  )
}
