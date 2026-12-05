import {
  type McpServer,
  type McpServerInput,
  type McpStatus,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

const key = ['mcp-servers'] as const

/** The user's own MCP servers. */
export function useMcpServers() {
  return useQuery({
    queryKey: key,
    queryFn: async () => unwrap(await window.api.invoke('mcp.list', {})).servers,
  })
}

export function useMcpActions() {
  const queryClient = useQueryClient()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: key })
  const save = useMutation<McpServer, ProtocolError, McpServerInput>({
    mutationFn: async (input) => unwrap(await window.api.invoke('mcp.save', input)).server,
    onSuccess: refresh,
  })
  const setEnabled = useMutation<void, ProtocolError, { id: string; enabled: boolean }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('mcp.setEnabled', input))
    },
    onSettled: refresh,
  })
  const setUsageLogging = useMutation<
    void,
    ProtocolError,
    { id: string; usageLogging: McpServer['usageLogging'] }
  >({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('mcp.setUsageLogging', input))
    },
    onSettled: refresh,
  })
  const remove = useMutation<void, ProtocolError, string>({
    mutationFn: async (id) => {
      unwrap(await window.api.invoke('mcp.delete', { id }))
    },
    onSuccess: refresh,
  })
  /** Connects to the servers, which only happens when asked for. */
  const check = useMutation<McpStatus[], ProtocolError>({
    mutationFn: async () => unwrap(await window.api.invoke('mcp.check', {})).statuses,
  })
  const signOut = useMutation<void, ProtocolError, string>({
    mutationFn: async (id) => {
      unwrap(await window.api.invoke('mcp.signOut', { id }))
    },
  })
  return { save, setEnabled, setUsageLogging, remove, check, signOut }
}

export type SignInState =
  | { id: string; state: 'starting' }
  | { id: string; state: 'waiting'; url: string }
  | { id: string; state: 'failed'; message: string }
  | { id: string; state: 'done' }
  | null

/**
 * One OAuth sign-in at a time. The page to approve it on opens in the browser; `stop` gives
 * up, as leaving the screen does.
 */
export function useMcpSignIn(onDone: () => void) {
  const [signIn, setSignIn] = useState<SignInState>(null)
  const unsubscribe = useRef<() => void>(undefined)
  useEffect(() => () => unsubscribe.current?.(), [])

  function stop() {
    unsubscribe.current?.()
    unsubscribe.current = undefined
    setSignIn(null)
  }

  function start(id: string) {
    stop()
    setSignIn({ id, state: 'starting' })
    unsubscribe.current = window.api.subscribe(
      'mcp.signIn',
      { id },
      {
        onItem: (item) => {
          if (item.state === 'waiting') {
            setSignIn({ id, state: 'waiting', url: item.url })
            window.open(item.url)
          } else {
            setSignIn({ id, state: 'done' })
            onDone()
          }
        },
        onEnd: (error) => {
          if (error) setSignIn({ id, state: 'failed', message: error.message })
        },
      },
    )
  }

  return { signIn, start, stop }
}
