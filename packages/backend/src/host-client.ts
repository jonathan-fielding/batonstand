import {
  describeZodError,
  type HostCallInput,
  type HostCallMessage,
  type HostCallName,
  type HostCallOutput,
  HostResultMessage,
  hostCalls,
  ProtocolError,
} from '@batonstand/protocol'

export interface HostClient {
  call<N extends HostCallName>(method: N, input: HostCallInput<N>): Promise<HostCallOutput<N>>
  /** Returns true if `raw` was a host result (and handled it). */
  handle(raw: unknown): boolean
  /** The connection to main is gone: fail every pending call. */
  close(): void
}

/** Calls main over the backend's port. Inputs and outputs are checked against `hostCalls`. */
export function createHostClient(send: (message: HostCallMessage) => void): HostClient {
  let nextId = 0
  const pending = new Map<
    number,
    { method: HostCallName; resolve(value: unknown): void; reject(error: Error): void }
  >()

  return {
    call(method, input) {
      const parsed = hostCalls[method].input.safeParse(input)
      if (!parsed.success) {
        const message = `${method}: ${describeZodError(parsed.error)}`
        return Promise.reject(new ProtocolError('invalid_input', message))
      }
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject })
        send({ kind: 'host-call', id, method, input: parsed.data })
      })
    },

    handle(raw) {
      const parsed = HostResultMessage.safeParse(raw)
      if (!parsed.success) return false
      const { id, result } = parsed.data
      const request = pending.get(id)
      if (!request) return true
      pending.delete(id)
      if (!result.ok) {
        request.reject(new ProtocolError(result.error.code, result.error.message))
        return true
      }
      const output = hostCalls[request.method].output.safeParse(result.value)
      if (output.success) request.resolve(output.data)
      else {
        const message = `${request.method}: ${describeZodError(output.error)}`
        request.reject(new ProtocolError('invalid_output', message))
      }
      return true
    },

    close() {
      const error = new ProtocolError('backend_unavailable', 'The connection to main closed')
      for (const request of pending.values()) request.reject(error)
      pending.clear()
    },
  }
}
