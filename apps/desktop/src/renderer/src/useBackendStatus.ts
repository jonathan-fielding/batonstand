import type { BackendStatus } from '@batonstand/protocol'
import { useEffect, useState } from 'react'

export function useBackendStatus(): BackendStatus | undefined {
  const [status, setStatus] = useState<BackendStatus>()
  useEffect(() => {
    let live = true
    const unsubscribe = window.api.backend.onStatus(setStatus)
    void window.api.backend.getStatus().then((initial) => {
      // A pushed status may already be newer than this reply.
      if (live) setStatus((current) => current ?? initial)
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return status
}
