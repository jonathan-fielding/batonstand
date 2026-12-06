import {
  NPM_REGISTRY_SETTING,
  type PluginPreview,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useSetting } from './settings.ts'

const installedKey = ['plugins'] as const

/** What a change to the installed plugins puts out of date. */
export function refreshPlugins(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: installedKey })
  void queryClient.invalidateQueries({ queryKey: ['themes'] })
}

export function useInstalledPlugins() {
  return useQuery({
    queryKey: installedKey,
    queryFn: async () => unwrap(await window.api.invoke('plugins.list', {})),
  })
}

/** A search of the registry; nothing is asked of it until one is made. */
export function usePluginSearch() {
  return useMutation({
    mutationFn: async (query: string) =>
      unwrap(await window.api.invoke('plugins.search', { query })).results,
  })
}

/** Every plugin the registry lists, asked for when the gallery is opened. */
export function usePluginGallery() {
  const registry = useSetting(NPM_REGISTRY_SETTING)
  return useQuery({
    queryKey: ['plugin-gallery', registry.data],
    queryFn: async () => unwrap(await window.api.invoke('plugins.search', { query: '' })).results,
    enabled: !registry.isPending,
    staleTime: 5 * 60 * 1000,
    retry: false,
  })
}

export function usePluginImage(name: string, version: string) {
  const registry = useSetting(NPM_REGISTRY_SETTING)
  return useQuery({
    queryKey: ['plugin-image', registry.data, name, version],
    queryFn: async () => unwrap(await window.api.invoke('plugins.image', { name, version })).image,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}

/**
 * Installing: the package is fetched and checked first, then shown to be confirmed or
 * dropped.
 */
export function useInstall() {
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState<PluginPreview>()
  const prepare = useMutation<PluginPreview, ProtocolError, { name: string; version?: string }>({
    mutationFn: async (wanted) => unwrap(await window.api.invoke('plugins.prepare', wanted)),
    onSuccess: setPreview,
  })
  const prepareFolder = useMutation<PluginPreview, ProtocolError, string>({
    mutationFn: async (path) => unwrap(await window.api.invoke('plugins.prepareFolder', { path })),
    onSuccess: setPreview,
  })
  const confirm = useMutation<void, ProtocolError, string>({
    mutationFn: async (token) => {
      unwrap(await window.api.invoke('plugins.confirm', { token }))
    },
    onSuccess: () => setPreview(undefined),
    onSettled: () => refreshPlugins(queryClient),
  })
  return {
    preview,
    prepare,
    prepareFolder,
    confirm,
    cancel() {
      if (preview) void window.api.invoke('plugins.cancel', { token: preview.token })
      setPreview(undefined)
      confirm.reset()
    },
  }
}

export function usePluginActions() {
  const queryClient = useQueryClient()
  const settled = () => refreshPlugins(queryClient)
  return {
    setEnabled: useMutation<void, ProtocolError, { name: string; enabled: boolean }>({
      mutationFn: async (input) => {
        unwrap(await window.api.invoke('plugins.setEnabled', input))
      },
      onSettled: settled,
    }),
    remove: useMutation<void, ProtocolError, string>({
      mutationFn: async (name) => {
        unwrap(await window.api.invoke('plugins.remove', { name }))
      },
      onSettled: settled,
    }),
    checkUpdates: useMutation<string[], ProtocolError>({
      mutationFn: async () => unwrap(await window.api.invoke('plugins.checkUpdates', {})).updated,
      onSettled: settled,
    }),
  }
}
