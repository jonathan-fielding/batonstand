import { displayMessage, type StoredSessionEvent, sinceCleared } from '@batonstand/protocol'

/** A tool call's input is cut to this: enough to say what was done. */
const MAX_TOOL_INPUT = 300

/**
 * A chat as markdown, for a forked chat to read: what was said by each side,
 * with the tools used named in between. Reverted events are the caller's to leave out.
 */
export function chatTranscript(
  title: string,
  events: readonly StoredSessionEvent[],
  /** Who the agent is called in it. */
  agentName = 'Claude',
): string {
  const parts: string[] = [`# Transcript of ${title}`]
  /** Who the last heading named, so one reply isn't headed twice. */
  let speaker: 'user' | 'claude' | undefined
  const say = (who: 'user' | 'claude', text: string) => {
    if (speaker !== who) parts.push(who === 'user' ? '## User' : `## ${agentName}`)
    speaker = who
    parts.push(text)
  }
  for (const event of sinceCleared(events)) {
    if (event.type === 'userMessage') {
      if (event.state !== 'sent') continue
      const files = event.attachments?.map((attachment) => `\`${attachment.path}\``)
      say('user', displayMessage(event.message))
      if (files?.length) say('user', `Attached: ${files.join(', ')}`)
      continue
    }
    if (event.type !== 'agent') continue
    const payload = event.rawPayload as {
      type?: string
      parent_tool_use_id?: string | null
      message?: { content?: unknown }
    }
    // A sub-agent's own messages are summed up by its parent's.
    if (payload.type !== 'assistant' || payload.parent_tool_use_id) continue
    if (!Array.isArray(payload.message?.content)) continue
    for (const block of payload.message.content as {
      type?: string
      text?: string
      name?: string
      input?: unknown
    }[]) {
      if (block.type === 'text' && block.text?.trim()) say('claude', block.text.trim())
      else if (block.type === 'tool_use' && block.name) {
        const input = JSON.stringify(block.input ?? {})
        const short = input.length > MAX_TOOL_INPUT ? `${input.slice(0, MAX_TOOL_INPUT)}…` : input
        say('claude', `_Used ${block.name}:_ \`${short.replaceAll('`', 'ˋ')}\``)
      }
    }
  }
  return `${parts.join('\n\n')}\n`
}

/** What a chat's agent is asked when the user moves the conversation to the other agent. */
export const HANDOFF_PROMPT =
  'I\u2019m going to continue this work with a different coding agent that can\u2019t see this ' +
  'conversation. Write a handoff document for it, in markdown, and reply with only that ' +
  'document: the goal, what has been done so far (files changed and why), decisions made and ' +
  'the reasons, what is left to do, anything that failed or is still uncertain, and anything ' +
  'the next agent must know. Don\u2019t change any files and don\u2019t run any commands.'

/** The text of the last reply in a turn: what the agent said after its final tool call. */
export function lastReply(events: readonly StoredSessionEvent[]): string {
  let reply = ''
  for (const event of events) {
    if (event.type !== 'agent') continue
    const payload = event.rawPayload as {
      type?: string
      parent_tool_use_id?: string | null
      message?: { content?: unknown }
    }
    if (payload.type !== 'assistant' || payload.parent_tool_use_id) continue
    if (!Array.isArray(payload.message?.content)) continue
    const blocks = payload.message.content as { type?: string; text?: string }[]
    const text = blocks
      .flatMap((block) => (block.type === 'text' && block.text?.trim() ? [block.text.trim()] : []))
      .join('\n\n')
    if (text) reply = text
  }
  return reply
}
