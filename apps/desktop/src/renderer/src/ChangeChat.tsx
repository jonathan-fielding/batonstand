import { type AgentType, chatChoice, isAgentType, type Session, unwrap } from '@batonstand/protocol'
import { Composer, type ModelChoice } from '@batonstand/ui/composer'
import { ApprovalCard, Transcript } from '@batonstand/ui/transcript'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useComposerState } from './composer-state.ts'
import { useFollowNewest } from './follow-newest.ts'
import { useSessionFeed, useSessionStream } from './session-stream.ts'
import { useInterrupt, useResolveApproval } from './sessions.ts'
import { useNewChatChoice } from './settings.ts'

/**
 * A chat about a whole change: its coordinator, which reads every workspace and messages their
 * agents. It shows as any chat does, but belongs to no workspace, so has no files to attach.
 */
export function ChangeChat({
  changeId,
  targets = [],
}: {
  changeId: string
  /** The change's workspaces, which a message can go to instead of the coordinator. */
  targets?: { id: string; name: string }[]
}) {
  const coordinator = useQuery({
    queryKey: ['changes', 'coordinator', changeId],
    queryFn: async () => unwrap(await window.api.invoke('changes.coordinator', { id: changeId })),
    staleTime: Number.POSITIVE_INFINITY,
  })
  const session = coordinator.data?.session
  if (coordinator.error) {
    return (
      <p role="alert" className="text-sm text-danger">
        {coordinator.error.message}
      </p>
    )
  }
  if (!session) return <p className="text-sm text-fg-muted">Starting the coordinator…</p>
  return <Chat key={session.id} session={session} targets={targets} />
}

function Chat({ session, targets }: { session: Session; targets: { id: string; name: string }[] }) {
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
        className="min-h-48 flex-1 overflow-y-auto rounded-lg border border-border p-3"
      >
        <div>
          {feed.events.length === 0 && (
            <p className="text-sm text-fg-muted">
              The coordinator sees every workspace of this change. Ask it to plan the work, check
              how the parts fit, or tell an agent something.
            </p>
          )}
          <Transcript events={feed.events} forkShortcut="" />
        </div>
      </section>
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
      {targets.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          To:
          <select
            aria-label="Send to"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="rounded-md border border-border bg-bg-elevated px-1 py-0.5 text-fg"
          >
            <option value="">Coordinator</option>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}’s agent
              </option>
            ))}
          </select>
        </label>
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
