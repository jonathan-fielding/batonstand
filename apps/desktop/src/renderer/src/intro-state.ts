import {
  INTRO_DONE_SETTING,
  type ProtocolError,
  type SystemCheck,
  unwrap,
} from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import { useSetSetting, useSetting } from './settings.ts'

/** Whether the first-run introduction is open. */
export const useIntroduction = create<{ open: boolean; setOpen: (open: boolean) => void }>(
  (set) => ({ open: false, setOpen: (open) => set({ open }) }),
)

/** Whether it has been finished or skipped; undefined until that's known. */
export function useIntroductionDone() {
  const done = useSetting(INTRO_DONE_SETTING)
  const set = useSetSetting(INTRO_DONE_SETTING)
  return { done: done.data, markDone: () => set.mutate(true) }
}

/** Whether Claude Code and git can be found; asked again by `refetch`. */
export function useSystemCheck(enabled: boolean) {
  return useQuery<SystemCheck, ProtocolError>({
    queryKey: ['system-check'],
    queryFn: async () => unwrap(await window.api.invoke('system.check', {})),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}
