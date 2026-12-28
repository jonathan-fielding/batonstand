import {
  AGENT_LABELS,
  isAgentType,
  MAX_ATTACHMENT_DATA_BYTES,
  ProtocolError,
  type StoredSessionEvent,
} from '@batonstand/protocol'
import type { CommandHandlers } from '../rpc-server.ts'
import { createSessionLog } from '../sessions/log.ts'
import { chatTranscript, HANDOFF_PROMPT, lastReply } from '../sessions/transcript.ts'
import { inWorkspace, type Kit, requireSessions } from './shared.ts'

export function sessionHandlers(kit: Kit) {
  const { db, sessions, reviews, attachments } = kit
  return {
    'sessions.list': ({ workspaceId }) => ({
      sessions: requireSessions(sessions).list(workspaceId),
    }),
    'sessions.create': async ({ workspaceId, agent }) => ({
      session: await requireSessions(sessions).create(workspaceId, { agent }),
    }),
    'sessions.setAgent': async ({ sessionId, agent }) => ({
      session: await requireSessions(sessions).setAgent(sessionId, agent),
    }),
    'sessions.send': async ({ sessionId, files, reviewThreadIds, ...message }) => {
      const service = requireSessions(sessions)
      if (!files?.length && !reviewThreadIds?.length) return service.send(sessionId, message)
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      const workspaceId = inWorkspace(session, 'Files and review comments')
      const attached = await attachments.find(workspaceId, files ?? [])
      const review = reviewThreadIds?.length
        ? await reviews.attach(workspaceId, reviewThreadIds)
        : undefined
      const result = await service.send(sessionId, {
        ...message,
        attachments: [...attached, ...(review ? [review.attachment] : [])],
      })
      await review?.sent()
      return result
    },
    'agent.commands': async (of) => ({ commands: await requireSessions(sessions).commands(of) }),
    'sessions.resolveApproval': ({ sessionId, requestId, response }) => {
      requireSessions(sessions).resolveApproval(sessionId, requestId, response)
      return {}
    },
    'sessions.rewind': ({ sessionId, userMessageId, resetFiles }) =>
      requireSessions(sessions).rewind(sessionId, userMessageId, { resetFiles }),
    'sessions.undoFileChanges': async ({ sessionId, turnId, path }) => {
      await requireSessions(sessions).undoFileChanges(sessionId, turnId, path)
      return {}
    },
    'sessions.editQueued': async ({ sessionId, id, message }) => {
      await requireSessions(sessions).editQueued(sessionId, id, message)
      return {}
    },
    'sessions.moveQueued': async ({ sessionId, id, before }) => {
      await requireSessions(sessions).moveQueued(sessionId, id, before)
      return {}
    },
    'sessions.cancelQueued': async ({ sessionId, id }) => {
      await requireSessions(sessions).cancelQueued(sessionId, id)
      return {}
    },
    'sessions.steerQueued': ({ sessionId, id }) =>
      requireSessions(sessions).steerQueued(sessionId, id),
    'sessions.pauseQueue': async ({ sessionId, paused }) => {
      await requireSessions(sessions).pauseQueue(sessionId, paused)
      return {}
    },
    'sessions.resumeAfterLimit': async ({ sessionId, model }) => {
      await requireSessions(sessions).resumeAfterLimit(sessionId, { model })
      return {}
    },
    'sessions.retryAfterSignIn': async ({ sessionId, model }) => {
      await requireSessions(sessions).retryAfterSignIn(sessionId, { model })
      return {}
    },
    'sessions.scheduleLimitResume': async ({ sessionId, scheduled }) => {
      await requireSessions(sessions).scheduleLimitResume(sessionId, scheduled)
      return {}
    },
    'sessions.dismissLimit': async ({ sessionId }) => {
      await requireSessions(sessions).dismissLimit(sessionId)
      return {}
    },
    'sessions.holdQueued': async ({ sessionId, id, held }) => {
      await requireSessions(sessions).holdQueued(sessionId, id, held)
      return {}
    },
    'sessions.close': async ({ sessionId, discard }) => {
      await requireSessions(sessions).close(sessionId, { discard })
      return {}
    },
    'sessions.reopen': async ({ sessionId }) => {
      await requireSessions(sessions).reopen(sessionId)
      return {}
    },
    'sessions.markViewed': async ({ sessionId }) => {
      await requireSessions(sessions).markViewed(sessionId)
      return {}
    },
    'sessions.fork': async ({ sessionId, turnId }) => {
      const service = requireSessions(sessions)
      const source = db.reads.getSession(sessionId)
      if (!source) throw new ProtocolError('not_found', 'That session no longer exists.')
      const log = createSessionLog(db)
      let events = log.read(sessionId)
      if (turnId !== undefined) {
        const turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        if (!turn) throw new ProtocolError('invalid_input', 'That turn is no longer in the chat.')
        const end = turn.endIndex
        if (end !== null) events = events.filter((event) => event.sessionIndex <= end)
      }
      if (!events.some((e) => e.type === 'userMessage' && e.state === 'sent')) {
        throw new ProtocolError('invalid_input', 'There’s nothing in this chat to fork yet.')
      }
      const title = source.title ?? 'a chat'
      let document = Buffer.from(chatTranscript(title, events))
      // A very long chat keeps its latest part.
      if (document.length > MAX_ATTACHMENT_DATA_BYTES) {
        document = document.subarray(document.length - MAX_ATTACHMENT_DATA_BYTES)
      }
      // Saved first: a chat that couldn't take its transcript isn't left behind.
      const workspaceId = inWorkspace(source, 'Forking')
      const file = await attachments.add({
        workspaceId,
        name: `Transcript of ${title.slice(0, 80)}.md`,
        data: document.toString('base64'),
      })
      const session = await service.create(workspaceId, {
        title: `Fork of ${title}`.slice(0, 200),
        model: source.model ?? undefined,
      })
      return { session, file }
    },
    'sessions.handOff': async ({ sessionId, agent, kind, model }) => {
      const service = requireSessions(sessions)
      const source = db.reads.getSession(sessionId)
      if (!source) throw new ProtocolError('not_found', 'That session no longer exists.')
      const log = createSessionLog(db)
      const said = (events: readonly StoredSessionEvent[]) =>
        events.some((e) => e.type === 'userMessage' && e.state === 'sent' && !e.revertedAt)
      if (!said(log.read(sessionId))) {
        throw new ProtocolError('invalid_input', 'There’s nothing in this chat to hand over yet.')
      }
      if (source.status === 'running' || source.status === 'waiting_for_user') {
        throw new ProtocolError('invalid_input', 'Wait for this chat to finish its turn first.')
      }
      const title = source.title ?? 'a chat'
      let name: string
      let text: string
      if (kind === 'summary') {
        // The chat's own agent writes it, in a turn of the chat itself.
        const asked = await service.send(sessionId, { message: HANDOFF_PROMPT, mode: 'queue' })
        const turnId = asked.turnId
        if (asked.state !== 'sent' || !turnId) {
          throw new ProtocolError('invalid_input', 'This chat couldn’t be asked just now.')
        }
        const deadline = Date.now() + 10 * 60_000
        let turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        while (turn?.outcome === 'running' || !turn) {
          if (Date.now() > deadline) {
            throw new ProtocolError('internal', 'Writing the handoff took too long.')
          }
          await new Promise((resolve) => setTimeout(resolve, 400))
          turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        }
        const end = turn.endIndex
        const events = log
          .read(sessionId)
          .filter(
            (e) => e.sessionIndex >= turn.startIndex && (end === null || e.sessionIndex <= end),
          )
        const reply = lastReply(events)
        if (turn.outcome === 'failed' || !reply) {
          throw new ProtocolError('internal', 'The agent didn’t write a handoff. Try again.')
        }
        name = `Handoff from ${title.slice(0, 80)}.md`
        text = `# Handoff from ${title}\n\n${reply}\n`
      } else {
        const events = log.read(sessionId).filter((e) => !e.revertedAt)
        name = `Transcript of ${title.slice(0, 80)}.md`
        text = chatTranscript(
          title,
          events,
          AGENT_LABELS[isAgentType(source.agentType) ? source.agentType : 'claude'],
        )
      }
      let document = Buffer.from(text)
      // A very long chat keeps its latest part.
      if (document.length > MAX_ATTACHMENT_DATA_BYTES) {
        document = document.subarray(document.length - MAX_ATTACHMENT_DATA_BYTES)
      }
      // Saved first: a chat that couldn't take its document isn't left behind.
      const workspaceId = inWorkspace(source, 'Handing off')
      const file = await attachments.add({
        workspaceId,
        name,
        data: document.toString('base64'),
      })
      const session = await service.create(workspaceId, {
        title: `${kind === 'summary' ? 'Handoff' : 'Continuing'}: ${title}`.slice(0, 200),
        agent,
        ...(model && { model }),
      })
      return { session, file }
    },
    'sessions.interrupt': async ({ sessionId }) => {
      await requireSessions(sessions).interrupt(sessionId)
      return {}
    },
  } satisfies Partial<CommandHandlers>
}
