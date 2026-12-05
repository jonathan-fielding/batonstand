import {
  type ChatChoice,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  newChatChoice,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

const settingKey = (key: string) => ['setting', key] as const

/** A stored setting's value (null when unset). */
export function useSetting(key: string) {
  return useQuery({
    queryKey: settingKey(key),
    queryFn: async () => unwrap(await window.api.invoke('settings.get', { key })).value,
  })
}

export function useSetSetting(key: string) {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, unknown>({
    mutationFn: async (value) => {
      unwrap(await window.api.invoke('settings.set', { key, value: value as never }))
    },
    // Shows the new value at once; the refetch afterwards confirms (or undoes) it.
    onMutate: (value) => queryClient.setQueryData(settingKey(key), value),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: settingKey(key) }),
  })
}

/** The model and effort new chats start with (Settings → Chat). */
export function useNewChatChoice(): ChatChoice {
  const model = useSetting(NEW_CHAT_MODEL_SETTING).data
  const effort = useSetting(NEW_CHAT_EFFORT_SETTING).data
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
