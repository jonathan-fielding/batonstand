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
export function ChangeChat({ changeId }: { changeId: string }) {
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
  return <Chat key={session.id} session={session} />
}

function Chat({ session }: { session: Session }) {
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
      <Composer
        initialDraft={useComposerState.getState().drafts[session.id] ?? ''}
        onDraftChange={(text) => setDraft(session.id, text)}
        placeholder="Ask the coordinator…"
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
