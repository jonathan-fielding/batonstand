import {
  type FolderSuggestions,
  INTRO_DONE_SETTING,
  type ProtocolError,
  type RepoHealth,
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

/** Git repositories in the usual places for code that aren't added yet. */
export function useFolderSuggestions(enabled: boolean) {
  return useQuery<FolderSuggestions['folders'], ProtocolError>({
    queryKey: ['repos', 'suggestions'],
    queryFn: async () => unwrap(await window.api.invoke('repos.suggestions', {})).folders,
    enabled,
    staleTime: 0,
    retry: false,
  })
}

/** What would get in the way of a first workspace in a repository. */
export function useRepoHealth(id: string | undefined) {
  return useQuery<RepoHealth, ProtocolError>({
    queryKey: ['repos', 'health', id],
    queryFn: async () => unwrap(await window.api.invoke('repos.health', { id: id ?? '' })),
    enabled: id !== undefined,
    staleTime: 0,
    retry: false,
  })
}

/** What a first workspace could be asked to do. */
export const FIRST_PROMPTS = [
  'Explain how this codebase is organised, and where I’d start.',
  'Find a small bug or rough edge and fix it.',
  'Suggest three improvements, with the effort each would take.',
]
