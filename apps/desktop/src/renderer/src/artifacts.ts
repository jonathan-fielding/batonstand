import {
  ARTIFACTS_ENABLED_SETTING,
  ARTIFACTS_TAB_SETTING,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCenterTabs } from './diffs.ts'
import { useSetting } from './settings.ts'

/** Whether artifacts are on at all (Settings → Artifacts). */
export const useArtifactsEnabled = () => useSetting(ARTIFACTS_ENABLED_SETTING).data !== false

/** Whether the right panel has its Artifacts tab. */
export function useArtifactsTab(): boolean {
  const enabled = useArtifactsEnabled()
  const shown = useSetting(ARTIFACTS_TAB_SETTING).data !== false
  return enabled && shown
}

/** One artifact and its versions. Read again when its workspace's files or artifacts change. */
export function useArtifact(artifactId: string | undefined) {
  return useQuery<CommandOutput<'artifacts.get'>, ProtocolError>({
    queryKey: ['artifact', artifactId],
    queryFn: async () =>
      unwrap(await window.api.invoke('artifacts.get', { artifactId: artifactId ?? '' })),
    enabled: artifactId !== undefined,
    retry: false,
  })
}

/** A workspace's artifacts and the files of its `.context`. */
export function useArtifacts(workspaceId: string) {
  return useQuery<CommandOutput<'artifacts.list'>, ProtocolError>({
    queryKey: ['artifacts', workspaceId],
    queryFn: async () => unwrap(await window.api.invoke('artifacts.list', { workspaceId })),
    staleTime: 0,
  })
}

/** Every workspace's artifacts, for the Artifacts page. */
export function useAllArtifacts() {
  return useQuery<CommandOutput<'artifacts.listAll'>, ProtocolError>({
    queryKey: ['artifacts-all'],
    queryFn: async () => unwrap(await window.api.invoke('artifacts.listAll', {})),
    staleTime: 0,
  })
}

export function usePublish(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<CommandOutput<'artifacts.publish'>, ProtocolError, string>({
    mutationFn: async (directory) =>
      unwrap(await window.api.invoke('artifacts.publish', { workspaceId, directory })),
    onSuccess: ({ artifact }) => {
      void queryClient.invalidateQueries({ queryKey: ['artifacts', workspaceId] })
      void queryClient.invalidateQueries({ queryKey: ['artifact', artifact.id] })
    },
  })
}

/** Deletes an artifact, closing the tab that shows it. */
export function useDeleteArtifact() {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, { id: string; workspaceId: string }>({
    mutationFn: async ({ id }) => {
      unwrap(await window.api.invoke('artifacts.delete', { artifactId: id }))
    },
    onSuccess: (_, { id, workspaceId }) => {
      const { artifacts, closeArtifact } = useCenterTabs.getState()
      if (artifacts[workspaceId]?.artifactId === id) closeArtifact(workspaceId)
      for (const queryKey of [['artifact', id], ['artifacts', workspaceId], ['artifacts-all']]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })
}

/** The templates, with their previews where they're to be seen. */
export function useTemplates({ previews = false, enabled = true } = {}) {
  return useQuery<CommandOutput<'artifacts.templates'>, ProtocolError>({
    queryKey: ['artifact-templates', previews],
    queryFn: async () => unwrap(await window.api.invoke('artifacts.templates', { previews })),
    staleTime: 0,
    enabled,
  })
}

/** The templates `@` can mention: none while artifacts are off. */
export function useMentionTemplates() {
  const enabled = useArtifactsEnabled()
  const { data } = useTemplates({ enabled })
  return enabled ? data?.templates.filter((template) => template.enabled) : undefined
}

/** A change to the templates; the lists are read again after it. */
export function useTemplateChange<N extends CommandName>(command: N) {
  const queryClient = useQueryClient()
  return useMutation<CommandOutput<N>, ProtocolError, CommandInput<N>>({
    mutationFn: async (input) => unwrap(await window.api.invoke(command, input)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['artifact-templates'] })
      void queryClient.invalidateQueries({ queryKey: ['artifact-template'] })
    },
  })
}
