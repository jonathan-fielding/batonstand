import {
  AGENT_LABELS,
  AGENT_TYPES,
  CLAUDE_MODELS,
  claudeModelLabel,
  EFFORT_LEVELS,
  EXPAND_TOOL_CALLS_SETTING,
  FOLLOW_UP_SETTING,
  KEEP_AWAKE_SETTING,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  NEW_CHAT_PLAN_SETTING,
} from '@batonstand/protocol'
import { EFFORT_LABELS } from '@batonstand/ui/composer'
import { useCopilotModels, useDefaultModel, useSetSetting, useSetting } from '../settings.ts'
import { Switch } from '../ui.tsx'

import { Row } from './controls.tsx'

/**
 * The model new chats start with, from every agent in one list. Picking one also picks the
 * agent: each option is `agent:model`, with nothing after the colon for that agent's own default.
 */
function NewChatModel() {
  const agent = useSetting(NEW_CHAT_AGENT_SETTING).value
  const model = useSetting(NEW_CHAT_MODEL_SETTING).value
  const setAgent = useSetSetting(NEW_CHAT_AGENT_SETTING)
  const setModel = useSetSetting(NEW_CHAT_MODEL_SETTING)
  const defaultModel = useDefaultModel()
  const copilot = useCopilotModels(true).models
  const current = `${agent}:${model}`
  const options = [
    {
      value: 'claude:',
      label: `Default${defaultModel ? ` (${claudeModelLabel(defaultModel)})` : ''} (${AGENT_LABELS.claude})`,
    },
    ...CLAUDE_MODELS.map((one) => ({
      value: `claude:${one.id}`,
      label: `${one.label} (${AGENT_LABELS.claude})`,
    })),
    { value: 'copilot:', label: `Default (${AGENT_LABELS.copilot})` },
    ...copilot.map((one) => ({
      value: `copilot:${one.id}`,
      label: `${one.label} (${AGENT_LABELS.copilot})`,
    })),
  ]
  // A choice that's no longer offered (a model turned off, or Copilot signed out) still shows.
  if (!options.some((option) => option.value === current)) {
    options.push({ value: current, label: `${model} (${AGENT_LABELS[agent]})` })
  }
  return (
    <select
      aria-label="Model for new chats"
      value={current}
      onChange={(event) => {
        const [which, ...rest] = event.target.value.split(':')
        const next = AGENT_TYPES.find((one) => one === which) ?? 'claude'
        setAgent.mutate(next)
        setModel.mutate(rest.join(':'))
      }}
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

function NewChatEffort() {
  const stored = useSetting(NEW_CHAT_EFFORT_SETTING).value
  const set = useSetSetting(NEW_CHAT_EFFORT_SETTING)
  return (
    <select
      aria-label="Effort for new chats"
      value={stored}
      onChange={(event) =>
        set.mutate(EFFORT_LEVELS.find((level) => level === event.target.value) ?? '')
      }
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      <option value="">Claude Code’s default</option>
      {EFFORT_LEVELS.map((level) => (
        <option key={level} value={level}>
          {EFFORT_LABELS[level]}
        </option>
      ))}
    </select>
  )
}

/** General → Chat: what new chats start with, what a message sent while the agent works does, and how chats read. */
export function ChatPage() {
  const value = useSetting(FOLLOW_UP_SETTING).value
  const set = useSetSetting(FOLLOW_UP_SETTING)
  const expand = useSetting(EXPAND_TOOL_CALLS_SETTING).value
  const setExpand = useSetSetting(EXPAND_TOOL_CALLS_SETTING)
  const newChatPlan = useSetting(NEW_CHAT_PLAN_SETTING).value
  const setNewChatPlan = useSetSetting(NEW_CHAT_PLAN_SETTING)
  const keepAwake = useSetting(KEEP_AWAKE_SETTING).value
  const setKeepAwake = useSetSetting(KEEP_AWAKE_SETTING)
  return (
    <>
      <Row
        title="Model for new chats"
        description="What a new chat or workspace starts with, from Claude Code or GitHub Copilot; a chat keeps its agent. Picking another in a chat changes that chat only. Choose which Copilot models appear under Agents & environment → GitHub Copilot."
      >
        <NewChatModel />
      </Row>
      <Row title="Effort for new chats" description="How hard a new chat starts out thinking.">
        <NewChatEffort />
      </Row>
      <Row
        title="Plan mode for new chats"
        description="New chats start in plan mode: the agent plans and asks before it changes anything. Switch it off in a chat's composer for that chat."
      >
        <Switch
          label="Plan mode for new chats"
          checked={newChatPlan}
          onChange={(on) => setNewChatPlan.mutate(on)}
        />
      </Row>
      <Row
        title="Follow-up behavior"
        description="What a message you send while Claude is working does. ⌘↵ does the other for one message, and a queued message can be steered in later."
      >
        <select
          aria-label="Follow-up behavior"
          value={value}
          onChange={(event) => set.mutate(event.target.value === 'steer' ? 'steer' : 'queue')}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          <option value="queue">Queue it until Claude finishes</option>
          <option value="steer">Steer: add it to the running turn</option>
        </select>
      </Row>
      <Row
        title="Expand tool calls"
        description="Show every tool call and the work of finished turns opened out, instead of folded. ⌃O switches this in a chat."
      >
        <Switch
          label="Expand tool calls"
          checked={expand}
          onChange={(on) => setExpand.mutate(on)}
        />
      </Row>
      <Row
        title="Caffeinate while agents are running"
        description="Keep your Mac from going to sleep while a chat is working. The display can still sleep, and closing the lid still sleeps the Mac."
      >
        <Switch
          label="Caffeinate while agents are running"
          checked={keepAwake}
          onChange={(on) => setKeepAwake.mutate(on)}
        />
      </Row>
    </>
  )
}
