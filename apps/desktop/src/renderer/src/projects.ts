import { type CommandInput, type ProtocolError, type Repo, unwrap } from '@batonstand/protocol'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'

/** Whether the New project dialog is open. */
export const useNewProject = create<{ open: boolean; setOpen(open: boolean): void }>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}))

/** A repository's name, or for a project's workspace, the names of its checkouts. */
export const projectMembers = (repo: Repo, repos: readonly Repo[]): Repo[] =>
  repo.memberRepoIds.flatMap((id) => repos.find((r) => r.id === id) ?? [])

export function useProjectActions() {
  const queryClient = useQueryClient()
  const changed = () => void queryClient.invalidateQueries({ queryKey: ['repos'] })
  return {
    create: useMutation<Repo, ProtocolError, CommandInput<'projects.create'>>({
      mutationFn: async (input) => unwrap(await window.api.invoke('projects.create', input)).repo,
      onSuccess: changed,
    }),
    update: useMutation<Repo, ProtocolError, CommandInput<'projects.update'>>({
      mutationFn: async (input) => unwrap(await window.api.invoke('projects.update', input)).repo,
      onSuccess: changed,
    }),
  }
}
