import {
  type ChatChoice,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  newChatChoice,
  type ProtocolError,
  readSetting,
  type SettingKey,
  type SettingType,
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

/** The model and effort new chats start with (Settings → Chat). */
export function useNewChatChoice(): ChatChoice {
  const model = useSetting(NEW_CHAT_MODEL_SETTING).value
  const effort = useSetting(NEW_CHAT_EFFORT_SETTING).value
  return newChatChoice(model, effort)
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
