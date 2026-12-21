import {
  type CommandInput,
  type ExtensionInfo,
  type FoundMention,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'
import { boardKey } from './ExtensionBoard.tsx'
import { useExtensionDialogs, useExtensionStarts } from './extension-dialogs.ts'
import { useSelection } from './selection.ts'
import { keepSubscribed } from './subscribe.ts'
import { reportUsage } from './usage.ts'

const key = ['extensions'] as const

/** The installed extensions that are turned on, with what each adds to the app. */
export function useExtensions() {
  return useQuery({
    queryKey: key,
    queryFn: async () => unwrap(await window.api.invoke('extensions.list', {})).extensions,
  })
}

/** A page's place in the app, as the selection holds it. Page ids have no slash. */
export const extensionPageId = (name: string, page: string) => `${name}/${page}`

export function splitPageId(id: string): { name: string; page: string } {
  const at = id.lastIndexOf('/')
  return { name: id.slice(0, at), page: id.slice(at + 1) }
}

export function showExtensionPage(name: string, page: string): void {
  useSelection.getState().select({ kind: 'extension', id: extensionPageId(name, page) })
}

export function runExtensionCommand(extension: ExtensionInfo, command: string): void {
  reportUsage('extensionCommand')
  // A failure arrives as a notice.
  void window.api.invoke('extensions.runCommand', { name: extension.name, command })
}

/**
 * What `#` searches in a composer, while any extension has something to find: those not turned
 * off in the repository the message is for.
 */
export function useMentionSearch(repositoryId: string | undefined) {
  const found = useExtensions().data?.some((one) => one.mentions && one.status !== 'failed')
  const search = useCallback(
    async (query: string): Promise<FoundMention[]> =>
      unwrap(await window.api.invoke('extensions.searchMentions', { query, repositoryId })).results,
    [repositoryId],
  )
  return found ? search : undefined
}

type PageListener = (name: string, page: string, message: unknown) => void
const pageListeners = new Set<PageListener>()

/** What extensions send to their pages, for whichever of them are on screen. */
export function onPageMessage(listener: PageListener): () => void {
  pageListeners.add(listener)
  return () => pageListeners.delete(listener)
}

/** Follows what extensions do. Once, at the top. */
export function useExtensionEvents(): void {
  const queryClient = useQueryClient()
  useEffect(
    () =>
      keepSubscribed((retry) =>
        window.api.subscribe(
          'extensions.events',
          {},
          {
            onItem: (event) => {
              switch (event.type) {
                case 'changed':
                  void queryClient.invalidateQueries({ queryKey: key })
                  break
                case 'openPage':
                  showExtensionPage(event.name, event.page)
                  break
                case 'openWorkspace':
                  useSelection.getState().select({ kind: 'workspace', id: event.workspaceId })
                  break
                case 'dialog':
                  useExtensionDialogs.getState().ask(event)
                  break
                case 'dialogClosed':
                  useExtensionDialogs.getState().close(event.id)
                  break
                case 'startChange':
                  useExtensionStarts.getState().ask(event)
                  break
                case 'startChangeClosed':
                  useExtensionStarts.getState().close(event.id)
                  break
                case 'boardChanged':
                  void queryClient.invalidateQueries({ queryKey: [...boardKey, event.name] })
                  break
                case 'pageMessage':
                  for (const listener of pageListeners) {
                    listener(event.name, event.page, event.message)
                  }
              }
            },
            // Questions still waiting are asked again once it's back.
            onEnd: () => {
              useExtensionDialogs.getState().clear()
              useExtensionStarts.getState().clear()
              retry()
            },
          },
        ),
      ),
    [queryClient],
  )
}

export function useExtensionActions() {
  const queryClient = useQueryClient()
  const settled = () => queryClient.invalidateQueries({ queryKey: key })
  return {
    restart: useMutation<void, ProtocolError, string>({
      mutationFn: async (name) => {
        unwrap(await window.api.invoke('extensions.restart', { name }))
      },
      onSettled: settled,
    }),
    forgetAddress: useMutation<void, ProtocolError, CommandInput<'extensions.forgetAddress'>>({
      mutationFn: async (input) => {
        unwrap(await window.api.invoke('extensions.forgetAddress', input))
      },
      onSettled: settled,
    }),
    setSetting: useMutation<void, ProtocolError, CommandInput<'extensions.setSetting'>>({
      mutationFn: async (input) => {
        unwrap(await window.api.invoke('extensions.setSetting', input))
      },
      onSettled: settled,
    }),
  }
}
