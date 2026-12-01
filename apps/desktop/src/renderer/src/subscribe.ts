/**
 * Subscribes to a backend stream, and again after it drops (a backend restart) until
 * stopped or the thing it's about is gone. Returns how to stop.
 */
export function keepSubscribed(subscribe: (retry: () => void) => () => void): () => void {
  let stopped = false
  let stop: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const connect = async () => {
    if (stopped) return
    const backend = await window.api.backend.getStatus()
    if (stopped) return
    if (backend.state !== 'running') {
      timer = setTimeout(() => void connect(), 500)
      return
    }
    stop = subscribe(() => {
      stop?.()
      timer = setTimeout(() => void connect(), 500)
    })
  }
  void connect()
  return () => {
    stopped = true
    clearTimeout(timer)
    stop?.()
  }
}
