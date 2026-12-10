import {
  type AgentType,
  type CommandInput,
  type CommandOutput,
  type FollowUpMode,
  type ProtocolError,
  type Session,
  unwrap,
} from '@batonstand/protocol'
import type { ModelChoice } from '@batonstand/ui/composer'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

const sessionsKey = (workspaceId: string) => ['sessions', workspaceId] as const

export function useSessions(workspaceId: string) {
  return useQuery({
    // No workspace, no chats.
    enabled: workspaceId !== '',
    queryKey: sessionsKey(workspaceId),
    queryFn: async () => unwrap(await window.api.invoke('sessions.list', { workspaceId })).sessions,
  })
}

/** Sends a message, creating the workspace's first session when there is none. */
export function useSendMessage(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<
    { sessionId: string },
    ProtocolError,
    {
      session: Session | undefined
      /** The agent of the chat made when there is no session yet. */
      agent?: AgentType
      message: string
      mode?: FollowUpMode
      files?: string[]
      reviewThreadIds?: string[]
    } & ModelChoice
  >({
    mutationFn: async ({ session, agent, ...message }) => {
      const target =
        session ??
        unwrap(await window.api.invoke('sessions.create', { workspaceId, agent })).session
      unwrap(await window.api.invoke('sessions.send', { sessionId: target.id, ...message }))
      return { sessionId: target.id }
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: sessionsKey(workspaceId) }),
  })
}

/** Gives a chat nothing has been said in the other agent (picking its model in the composer). */
export function useSetAgent(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, { sessionId: string; agent: AgentType }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.setAgent', input))
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: sessionsKey(workspaceId) }),
  })
}

export function useInterrupt() {
  return useMutation<void, ProtocolError, string>({
    mutationFn: async (sessionId) => {
      unwrap(await window.api.invoke('sessions.interrupt', { sessionId }))
    },
  })
}

/** Tries again the turn Claude Code couldn't sign in for. */
export function useRetryAfterSignIn() {
  return useMutation<void, ProtocolError, CommandInput<'sessions.retryAfterSignIn'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.retryAfterSignIn', input))
    },
  })
}

/** Rewinds a chat; the session stream shows what it reverted. */
export function useRewind() {
  return useMutation<
    CommandOutput<'sessions.rewind'>,
    ProtocolError,
    CommandInput<'sessions.rewind'>
  >({
    mutationFn: async (input) => unwrap(await window.api.invoke('sessions.rewind', input)),
  })
}

export function useUndoFileChanges() {
  return useMutation<void, ProtocolError, CommandInput<'sessions.undoFileChanges'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.undoFileChanges', input))
    },
  })
}

/** Answers a tool approval. */
export function useResolveApproval() {
  return useMutation<void, ProtocolError, CommandInput<'sessions.resolveApproval'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.resolveApproval', input))
    },
    onError: (error) => console.warn('[approvals]', error.message),
  })
}

/** The queue's operations; the session stream shows their effect. */
export function useQueueActions() {
  const run =
    <
      K extends
        | 'sessions.editQueued'
        | 'sessions.moveQueued'
        | 'sessions.cancelQueued'
        | 'sessions.steerQueued'
        | 'sessions.holdQueued'
        | 'sessions.pauseQueue',
    >(
      command: K,
    ) =>
    async (input: CommandInput<K>) => {
      unwrap(await window.api.invoke(command, input as never))
    }
  const report = (error: ProtocolError) => console.warn('[queue]', error.message)
  return {
    edit: useMutation({ mutationFn: run('sessions.editQueued'), onError: report }),
    move: useMutation({ mutationFn: run('sessions.moveQueued'), onError: report }),
    cancel: useMutation({ mutationFn: run('sessions.cancelQueued'), onError: report }),
    steer: useMutation({ mutationFn: run('sessions.steerQueued'), onError: report }),
    hold: useMutation({ mutationFn: run('sessions.holdQueued'), onError: report }),
    pause: useMutation({ mutationFn: run('sessions.pauseQueue'), onError: report }),
  }
}

/** What can be done about a usage limit; the session stream shows the effect. */
export function useUsageLimitActions() {
  const resume = useMutation<void, ProtocolError, CommandInput<'sessions.resumeAfterLimit'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.resumeAfterLimit', input))
    },
  })
  const schedule = useMutation<void, ProtocolError, CommandInput<'sessions.scheduleLimitResume'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.scheduleLimitResume', input))
    },
  })
  const dismiss = useMutation<void, ProtocolError, CommandInput<'sessions.dismissLimit'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sessions.dismissLimit', input))
    },
  })
  return { resume, schedule, dismiss }
}
