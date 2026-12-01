import {
  type ProtocolError,
  type TerminalOutput,
  type TerminalSize,
  type TerminalTab,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { keepSubscribed } from './subscribe.ts'

/** Which terminal each workspace shows, and requests to focus it (⌘J). */
export const useTerminalSelection = create<{
  selected: Record<string, string>
  /** Goes up each time the keyboard should move to the terminal. */
  focusRequest: number
  /** Workspaces whose terminals are in the main area ("big terminal"). */
  big: Record<string, boolean>
  select(workspaceId: string, id: string): void
  focus(): void
  setBig(workspaceId: string, big: boolean): void
}>()((set) => ({
  selected: {},
  focusRequest: 0,
  big: {},
  setBig: (workspaceId, big) => set((state) => ({ big: { ...state.big, [workspaceId]: big } })),
  select: (workspaceId, id) =>
    set((state) => ({ selected: { ...state.selected, [workspaceId]: id } })),
  focus: () => set((state) => ({ focusRequest: state.focusRequest + 1 })),
}))

/** A workspace's terminals, live; undefined until the first list arrives. */
export function useTerminals(workspaceId: string): TerminalTab[] | undefined {
  const [state, setState] = useState<{ workspaceId: string; terminals: TerminalTab[] }>()
  useEffect(
    () =>
      keepSubscribed((retry) =>
        window.api.subscribe(
          'terminals.list',
          { workspaceId },
          {
            onItem: ({ terminals }) => setState({ workspaceId, terminals }),
            onEnd: (error) => {
              if (error?.code !== 'not_found') retry()
            },
          },
        ),
      ),
    [workspaceId],
  )
  return state?.workspaceId === workspaceId ? state.terminals : undefined
}

/** One terminal's output: a snapshot, then what follows; again after a backend restart. */
export const subscribeTerminal =
  (id: string) => (size: TerminalSize, listener: (output: TerminalOutput) => void) =>
    keepSubscribed((retry) =>
      window.api.subscribe(
        'terminals.output',
        { id, ...size },
        {
          onItem: listener,
          onEnd: (error) => {
            if (error?.code !== 'not_found') retry()
          },
        },
      ),
    )

export const writeTerminal = (id: string, data: string) =>
  void window.api.invoke('terminals.write', { id, data })

export const resizeTerminal = (id: string, size: TerminalSize) =>
  void window.api.invoke('terminals.resize', { id, ...size })

/**
 * The local ports that what runs in a workspace's terminals listens on, looked for every few
 * seconds while something runs.
 */
export function useLocalPorts(workspaceId: string, running: boolean): number[] {
  const ports = useQuery({
    queryKey: ['terminal-ports', workspaceId],
    enabled: running,
    refetchInterval: 3000,
    queryFn: async () => unwrap(await window.api.invoke('terminals.ports', { workspaceId })).ports,
  })
  return running ? (ports.data ?? []) : []
}

export const localUrl = (port: number) => `http://localhost:${port}`

export function useTerminalActions(workspaceId: string) {
  const select = useTerminalSelection((state) => state.select)
  const create = useMutation<TerminalTab, ProtocolError>({
    mutationFn: async () =>
      unwrap(
        // The panel resizes it to fit as soon as it shows.
        await window.api.invoke('terminals.create', { workspaceId, cols: 80, rows: 24 }),
      ).terminal,
    onSuccess: (terminal) => {
      select(workspaceId, terminal.id)
      useTerminalSelection.getState().focus()
    },
  })
  const close = useMutation<void, ProtocolError, string>({
    mutationFn: async (id) => {
      unwrap(await window.api.invoke('terminals.close', { id }))
    },
  })
  return { create, close }
}
