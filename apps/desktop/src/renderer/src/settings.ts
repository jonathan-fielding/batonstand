import {
  type AgentType,
  type ChatChoice,
  COPILOT_HIDDEN_MODELS_SETTING,
  type CopilotModels,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  newChatChoice,
  type ProtocolError,
  readSetting,
  type SettingKey,
  type SettingType,
  shownCopilotModels,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

const settingKey = (key: string) => ['setting', key] as const

/**
 * A setting. `value` is its default until it's read; `data` is undefined until then, for what
 * mustn't act on a default.
 */
export function useSetting<K extends SettingKey>(key: K) {
  const query = useQuery({
    queryKey: settingKey(key),
    queryFn: async () => unwrap(await window.api.invoke('settings.get', { key })).value,
    select: (stored) => readSetting(key, stored),
  })
  return {
    data: query.data,
    value: query.data === undefined ? readSetting(key, null) : query.data,
    isPending: query.isPending,
  }
}

export function useSetSetting<K extends SettingKey>(key: K) {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, SettingType<K>>({
    mutationFn: async (value) => {
      unwrap(await window.api.invoke('settings.set', { key, value }))
    },
    // Shows the new value at once; the refetch afterwards confirms (or undoes) it.
    onMutate: (value) => queryClient.setQueryData(settingKey(key), value),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: settingKey(key) }),
  })
}

/** The agent new chats start with (Settings → Chat). */
export function useNewChatAgent(): AgentType {
  return useSetting(NEW_CHAT_AGENT_SETTING).value
}

/**
 * The model and effort new chats start with (Settings → Chat). The model setting is for the
 * agent new chats start with, so another agent's chats start with its own default.
 */
export function useNewChatChoice(agent: AgentType = 'claude'): ChatChoice {
  const model = useSetting(NEW_CHAT_MODEL_SETTING).value
  const effort = useSetting(NEW_CHAT_EFFORT_SETTING).value
  const startsWith = useNewChatAgent()
  return newChatChoice(agent === startsWith ? model : undefined, effort)
}

const COPILOT_MODELS_KEY = ['copilot.models'] as const
const copilotModelsQuery = {
  queryKey: COPILOT_MODELS_KEY,
  queryFn: async () => unwrap(await window.api.invoke('copilot.models', {})),
  // The backend keeps it for an hour; asking it again is cheap.
  staleTime: 10 * 60_000,
}
const NO_COPILOT_MODELS: CopilotModels = { models: [], problem: null, executable: null }

/** Asks for Copilot's models at start, so every picker has them the first time it opens. */
export function usePrefetchCopilotModels() {
  const queryClient = useQueryClient()
  useEffect(() => {
    void queryClient.prefetchQuery(copilotModelsQuery)
  }, [queryClient])
}

/**
 * What Copilot says about itself, once `enabled` (a chat or a setting is for Copilot): asking
 * starts Copilot, so nothing asks before that. `refresh` asks again, past what was kept.
 */
export function useCopilotStatus(enabled: boolean) {
  const queryClient = useQueryClient()
  const asked = useQuery({ ...copilotModelsQuery, enabled })
  const refresh = useMutation<CopilotModels, ProtocolError>({
    mutationFn: async () => unwrap(await window.api.invoke('copilot.models', { refresh: true })),
    onSuccess: (status) => queryClient.setQueryData(COPILOT_MODELS_KEY, status),
  })
  return {
    status: asked.data ?? NO_COPILOT_MODELS,
    asking: asked.isFetching || refresh.isPending,
    refresh: () => refresh.mutate(),
  }
}

/** The models the user's Copilot account offers, less those turned off in Settings → GitHub Copilot. */
export function useCopilotModels(enabled: boolean): CopilotModels {
  const { status } = useCopilotStatus(enabled)
  const hidden = useSetting(COPILOT_HIDDEN_MODELS_SETTING).value
  return { ...status, models: shownCopilotModels(status.models, hidden) }
}

const DEFAULT_MODEL_KEY = ['claude.defaultModel'] as const

/**
 * The model Claude Code uses when none is chosen; undefined until it's known. The backend asks
 * Claude Code at the first call, so it's known before any chat has run; it's checked again
 * after each turn, as a new chat's start says it too.
 */
export function useDefaultModel(running = false): string | undefined {
  const queryClient = useQueryClient()
  const known = useQuery({
    queryKey: DEFAULT_MODEL_KEY,
    queryFn: async () => unwrap(await window.api.invoke('claude.defaultModel', {})).model,
    staleTime: Number.POSITIVE_INFINITY,
  })
  useEffect(() => {
    if (!running) void queryClient.invalidateQueries({ queryKey: DEFAULT_MODEL_KEY })
  }, [running, queryClient])
  return known.data ?? undefined
}
