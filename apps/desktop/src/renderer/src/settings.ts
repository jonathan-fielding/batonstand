import { CLAUDE_DEFAULT_MODEL_SETTING, type ProtocolError, unwrap } from '@batonstand/protocol'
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

/**
 * The model Claude Code uses when none is chosen, as it last said; undefined until a chat has
 * run. Checked again after each turn, as a session's start is when it's learned.
 */
export function useDefaultModel(running = false): string | undefined {
  const queryClient = useQueryClient()
  const setting = useSetting(CLAUDE_DEFAULT_MODEL_SETTING)
  useEffect(() => {
    if (!running)
      void queryClient.invalidateQueries({ queryKey: settingKey(CLAUDE_DEFAULT_MODEL_SETTING) })
  }, [running, queryClient])
  return typeof setting.data === 'string' ? setting.data : undefined
}
