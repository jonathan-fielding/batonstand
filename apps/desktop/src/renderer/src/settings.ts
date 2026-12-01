import { type ProtocolError, unwrap } from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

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
