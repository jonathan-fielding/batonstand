import {
  type CommandInput,
  type FileAttachment,
  MAX_ATTACHMENT_DATA_BYTES,
  MAX_ATTACHMENTS,
  unwrap,
} from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { useComposerState } from './composer-state.ts'

/** ⌘U asks the chat to pick files; it may have to come up first. */
export const useAttachRequest = create<{
  requested: boolean
  request(): void
  taken(): void
}>()((set) => ({
  requested: false,
  request: () => set({ requested: true }),
  taken: () => set({ requested: false }),
}))

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  // In pieces: one call can't take millions of arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

type Source = CommandInput<'attachments.add'>

/** A saved picture as a data URL, or null if there's nothing to show. */
export function useAttachmentImage(workspaceId: string | null, path: string) {
  return useQuery({
    queryKey: ['attachment-image', workspaceId, path],
    // A saved file doesn't change.
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const { image } = unwrap(
        await window.api.invoke('attachments.preview', { workspaceId, path }),
      )
      return image && `data:${image.type};base64,${image.data}`
    },
  })
}

/**
 * The file a message's picture names: a path, or a `file:` address. Null for the web, which the
 * app doesn't reach.
 */
export function imagePath(src: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^file:/i.test(src)) return null
  const path = src.replace(/^file:\/\/(localhost)?/i, '').replace(/[?#].*$/, '')
  try {
    return decodeURIComponent(path) || null
  } catch {
    return path || null
  }
}

/** A picture a message shows, from the workspace, as a data URL; null if it can't be shown. */
export function useMessageImage(workspaceId: string, src: string) {
  const path = imagePath(src)
  return useQuery({
    queryKey: ['message-image', workspaceId, path],
    enabled: path !== null,
    // An agent may save over a screenshot it showed before.
    staleTime: 30_000,
    queryFn: async () => {
      const { image } = unwrap(
        await window.api.invoke('files.image', { workspaceId, path: path ?? '' }),
      )
      return image && `data:${image.type};base64,${image.data}`
    },
  })
}

/** Once, at the start: old copies of files that will never be sent are deleted. */
export function usePruneAttachments() {
  useQuery({
    queryKey: ['attachment-prune'],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const keep = Object.values(useComposerState.getState().files)
        .flat()
        .map((file) => file.path)
      return unwrap(await window.api.invoke('attachments.prune', { keep })).removed
    },
  })
}

/**
 * Adding files to a next message: picked, dropped, pasted, or a long paste. Without a
 * workspace they wait for the one the New workspace dialog makes.
 */
export function useAttach(workspaceId: string | null, key: string) {
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<string>()

  /** Saves each in the workspace, in order, and adds it to the message. */
  const add = async (sources: (() => Promise<Source>)[]) => {
    if (sources.length === 0) return
    setError(undefined)
    setPending((n) => n + sources.length)
    for (const source of sources) {
      try {
        if ((useComposerState.getState().files[key]?.length ?? 0) >= MAX_ATTACHMENTS) {
          throw new Error(`A message takes up to ${MAX_ATTACHMENTS} files.`)
        }
        const { attachment } = unwrap(await window.api.invoke('attachments.add', await source()))
        useComposerState.getState().addFile(key, attachment)
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error))
      } finally {
        setPending((n) => n - 1)
      }
    }
  }

  const addPaths = (paths: string[]) =>
    add(paths.map((path) => async () => ({ workspaceId, path })))

  return {
    pending,
    error,
    pick: async () => addPaths(await window.api.pickFiles({ title: 'Attach files' })),
    addFiles: (files: File[]) =>
      add(
        files.map((file) => async () => {
          // A file on disk is copied from there; a pasted picture exists only here.
          const path = window.api.pathForFile(file)
          if (path) return { workspaceId, path }
          if (file.size > MAX_ATTACHMENT_DATA_BYTES) throw new Error('That’s too large to attach.')
          return { workspaceId, name: file.name || 'pasted', data: await base64(file) }
        }),
      ),
    addText: (text: string) =>
      add([
        async () => ({
          workspaceId,
          name: `pasted_text_${Date.now().toString(36)}.txt`,
          data: await base64(new Blob([text])),
        }),
      ]),
    remove: (file: FileAttachment) => {
      useComposerState.getState().removeFiles(key, [file.path])
      // The saved copy goes too; if that fails, it's only a file in .context.
      void window.api.invoke('attachments.discard', { workspaceId, path: file.path })
    },
  }
}
