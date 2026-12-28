import {
  AGENT_CONTROL_SETTING,
  AGENT_PREVIEW_SETTING,
  ANTHROPIC_API_KEY_SECRET,
  CLAUDE_MODELS,
  CLAUDE_TOOL_APPROVALS_SETTING,
  DIFF_COMMENTS_TOOL_SETTING,
  GENERAL_PROMPT_SETTING,
  type ProtocolError,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  type SecretStatus,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSetSetting, useSetting } from '../settings.ts'
import { BUTTON, Switch } from '../ui.tsx'

import { Row, TextSetting, Toggle } from './controls.tsx'

const secretKey = ['secrets', ANTHROPIC_API_KEY_SECRET] as const

/** The AI review's model; the first choice leaves it to Claude Code. */
function ReviewModel() {
  const stored = useSetting(REVIEW_MODEL_SETTING).value
  const set = useSetSetting(REVIEW_MODEL_SETTING)
  return (
    <select
      aria-label="Review model"
      value={stored}
      onChange={(event) => set.mutate(event.target.value)}
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      <option value="">Default</option>
      {CLAUDE_MODELS.map((model) => (
        <option key={model.id} value={model.id}>
          {model.label}
        </option>
      ))}
    </select>
  )
}

const signInHelp = (
  <>
    Claude Code uses its own login. If it isn’t signed in, run <code>claude</code> in Terminal and
    sign in with <code>/login</code>, or add an API key below.
  </>
)

/**
 * Agents → Claude Code: how Claude Code signs in. An API key saved
 * here wins over the user's own Claude Code login. The key is stored encrypted by main and is
 * never sent back to the window.
 */
export function ClaudeCodePage() {
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: secretKey,
    queryFn: async (): Promise<SecretStatus> =>
      unwrap(await window.api.invoke('secrets.status', { key: ANTHROPIC_API_KEY_SECRET })).status,
  })
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const refresh = () => queryClient.invalidateQueries({ queryKey: secretKey })
  const save = useMutation<void, ProtocolError, string>({
    mutationFn: async (value) => {
      unwrap(await window.api.invoke('secrets.set', { key: ANTHROPIC_API_KEY_SECRET, value }))
    },
    onSuccess: () => {
      setKey('')
      setReplacing(false)
      void refresh()
    },
  })
  const remove = useMutation<void, ProtocolError>({
    mutationFn: async () => {
      unwrap(await window.api.invoke('secrets.delete', { key: ANTHROPIC_API_KEY_SECRET }))
    },
    onSuccess: () => void refresh(),
  })

  const approvals = useSetting(CLAUDE_TOOL_APPROVALS_SETTING).value
  const setApprovals = useSetSetting(CLAUDE_TOOL_APPROVALS_SETTING)
  const hasKey = status.data === 'set'
  const editing = status.data === 'unset' || replacing
  return (
    <>
      <Row
        title="Sign-in"
        description={
          <span data-testid="sign-in-mode">
            {hasKey ? 'Claude Code uses the API key below.' : signInHelp}
          </span>
        }
      />
      <Row
        title="Anthropic API key"
        description={
          status.data === 'unreadable'
            ? 'A key is saved but can no longer be read (the Keychain item may have been reset). Remove it and add it again.'
            : 'Optional. Used instead of your Claude Code login, for new and existing chats from their next message. Stored encrypted on this Mac.'
        }
      >
        {editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (key.trim()) save.mutate(key.trim())
            }}
          >
            <input
              type="password"
              aria-label="Anthropic API key"
              placeholder="sk-ant-…"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 font-mono text-sm select-text"
            />
            <button type="submit" disabled={!key.trim() || save.isPending} className={BUTTON}>
              Save
            </button>
            {replacing && (
              <button type="button" className={BUTTON} onClick={() => setReplacing(false)}>
                Cancel
              </button>
            )}
          </form>
        ) : (
          <>
            {hasKey && (
              <>
                <span className="font-mono text-sm text-fg-muted" data-testid="api-key-saved">
                  Saved
                </span>
                <button type="button" className={BUTTON} onClick={() => setReplacing(true)}>
                  Replace
                </button>
              </>
            )}
            <button
              type="button"
              disabled={remove.isPending}
              className={BUTTON}
              onClick={() => remove.mutate()}
            >
              Remove
            </button>
          </>
        )}
      </Row>
      <Row
        title="Tool approvals"
        description="Ask before Claude runs commands or edits files that your Claude Code settings don’t already allow. Off, Claude works without asking. GitHub Copilot chats follow this too: they ask before commands, edits and MCP tools, and always allow only once. Edits outside the workspace are refused either way. Applies from each chat’s next message."
      >
        <Switch
          label="Ask before tool calls"
          checked={approvals}
          onChange={(on) => setApprovals.mutate(on)}
        />
      </Row>
      <Row
        title="Agents read review comments"
        description="Let Claude read the open review comments on a workspace’s diff whenever it wants. Off, it only sees the comments you add to a message. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={DIFF_COMMENTS_TOOL_SETTING} label="Agents read review comments" />
      </Row>
      <Row
        title="Allow agents to use previews"
        description="Let Claude open pages in a workspace’s browser preview, read them, click and type in them, run scripts there and take pictures. On this Mac it does so without asking; on a site in a repository’s preview URLs, where you may be signed in, it asks you each time. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={AGENT_PREVIEW_SETTING} label="Allow agents to use previews" />
      </Row>
      <Row
        title="Allow agents to edit workspaces"
        description="Let Claude create and archive workspaces, start other chats and send them messages, add repositories and organise the sidebar. It asks you before changing a repository’s scripts. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={AGENT_CONTROL_SETTING} label="Allow agents to edit workspaces" />
      </Row>
      <Row
        title="General preferences"
        description="Optional. Your own instructions, added to the first message of every chat, such as how you like code written or explained."
      >
        <TextSetting
          settingKey={GENERAL_PROMPT_SETTING}
          label="General preferences"
          placeholder="Keep answers short; prefer small functions"
          rows={4}
        />
      </Row>
      <Row
        title="Review model"
        description="The model that reviews a workspace’s edits when you click Review."
      >
        <ReviewModel />
      </Row>
      <Row
        title="Code review preferences"
        description="Optional. Added to every review request, such as “check error handling closely”."
      >
        <TextSetting
          settingKey={REVIEW_PREFERENCES_SETTING}
          label="Code review preferences"
          placeholder="Check error handling closely"
          rows={3}
        />
      </Row>
      {(save.error ?? remove.error) && (
        <p role="alert" className="text-sm text-danger">
          {(save.error ?? remove.error)?.message}
        </p>
      )}
    </>
  )
}
