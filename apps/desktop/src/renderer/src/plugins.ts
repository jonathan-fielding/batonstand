import {
  NPM_REGISTRY_SETTING,
  type PluginPreview,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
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

/** Asking the registry for every plugin it lists. */
export const galleryQuery = (registry: string | undefined) => ({
  queryKey: ['plugin-gallery', registry] as const,
  queryFn: async () => unwrap(await window.api.invoke('plugins.search', { query: '' })).results,
  staleTime: 5 * 60 * 1000,
  retry: false,
})

/** Asking for a version's picture. */
export const imageQuery = (registry: string | undefined, name: string, version: string) => ({
  queryKey: ['plugin-image', registry, name, version] as const,
  queryFn: async () => unwrap(await window.api.invoke('plugins.image', { name, version })).image,
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
})

/** Every plugin the registry lists, asked for when the gallery is opened. */
export function usePluginGallery() {
  const registry = useSetting(NPM_REGISTRY_SETTING)
  return useQuery({ ...galleryQuery(registry.data), enabled: !registry.isPending })
}

export function usePluginImage(name: string, version: string) {
  const registry = useSetting(NPM_REGISTRY_SETTING)
  return useQuery(imageQuery(registry.data, name, version))
}

/**
 * Asks for the gallery and the pictures of the named plugins ahead of time, so a page that
 * shows them has them at once. Nothing happens until `enabled`.
 */
export function usePrefetchPluginImages(names: readonly string[], enabled: boolean) {
  const registry = useSetting(NPM_REGISTRY_SETTING)
  const queryClient = useQueryClient()
  const wanted = names.join('\n')
  useEffect(() => {
    if (!enabled || registry.isPending) return
    void (async () => {
      const listings = await queryClient
        .fetchQuery(galleryQuery(registry.data))
        .catch(() => undefined)
      for (const listing of listings ?? []) {
        if (wanted.split('\n').includes(listing.name)) {
          void queryClient.prefetchQuery(imageQuery(registry.data, listing.name, listing.version))
        }
      }
    })()
  }, [enabled, registry.isPending, registry.data, wanted, queryClient])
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
