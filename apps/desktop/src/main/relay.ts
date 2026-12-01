import {
  ClientMessage,
  describeZodError,
  type ProtocolErrorShape,
  ServerMessage,
} from '@batonstand/protocol'

/** A window's end of the protocol. `id` is stable for the window's lifetime. */
export interface RendererLink {
  readonly id: number
  send(message: ServerMessage): void
}

export interface BackendLink {
  /** Returns false if the backend isn't running, so nothing was sent. */
  send(message: ClientMessage): boolean
}

interface Route {
  renderer: RendererLink
  /** The id or channel number the renderer chose. */
  local: number
}

interface StreamRoute extends Route {
  /** Index of the next item, so an end marker sent by main counts what was delivered. */
  nextIndex: number
}

const unavailable: ProtocolErrorShape = {
  code: 'backend_unavailable',
  message: 'The backend stopped before replying',
}

/**
 * Main's side of the backend's connection: relays protocol messages between windows and the backend.
 * Every window numbers its own requests and channels from 0, so the relay gives each one a
 * backend-wide number and maps replies back.
 */
export class Relay {
  readonly #backend: BackendLink
  readonly #onInvalid: (description: string) => void
  #nextId = 0
  #nextChannel = 0
  readonly #requests = new Map<number, Route>()
  readonly #streams = new Map<number, StreamRoute>()

  constructor(backend: BackendLink, onInvalid: (description: string) => void = () => {}) {
    this.#backend = backend
    this.#onInvalid = onInvalid
  }

  fromRenderer(renderer: RendererLink, raw: unknown): void {
    const parsed = ClientMessage.safeParse(raw)
    if (!parsed.success) {
      this.#onInvalid(`from renderer ${renderer.id}: ${describeZodError(parsed.error)}`)
      return
    }
    const message = parsed.data
    switch (message.kind) {
      case 'request': {
        const id = this.#nextId++
        this.#requests.set(id, { renderer, local: message.id })
        if (!this.#backend.send({ ...message, id })) {
          this.#requests.delete(id)
          const error = {
            code: 'backend_unavailable',
            message: 'The backend is not running',
          } as const
          renderer.send({ kind: 'response', id: message.id, result: { ok: false, error } })
        }
        return
      }
      case 'subscribe': {
        if (this.#findStream(renderer, message.channel) !== undefined) {
          this.#onInvalid(`renderer ${renderer.id} reused open channel ${message.channel}`)
          return
        }
        const channel = this.#nextChannel++
        this.#streams.set(channel, { renderer, local: message.channel, nextIndex: 0 })
        if (!this.#backend.send({ ...message, channel })) {
          this.#streams.delete(channel)
          const error = {
            code: 'backend_unavailable',
            message: 'The backend is not running',
          } as const
          renderer.send({ kind: 'stream-end', channel: message.channel, index: 0, error })
        }
        return
      }
      case 'unsubscribe': {
        const channel = this.#findStream(renderer, message.channel)
        if (channel === undefined) return
        this.#streams.delete(channel)
        this.#backend.send({ kind: 'unsubscribe', channel })
        return
      }
    }
  }

  fromBackend(raw: unknown): void {
    const parsed = ServerMessage.safeParse(raw)
    if (!parsed.success) {
      this.#onInvalid(`from backend: ${describeZodError(parsed.error)}`)
      return
    }
    const message = parsed.data
    switch (message.kind) {
      case 'response': {
        const route = this.#requests.get(message.id)
        if (!route) return
        this.#requests.delete(message.id)
        route.renderer.send({ ...message, id: route.local })
        return
      }
      case 'stream-item': {
        const route = this.#streams.get(message.channel)
        if (!route) return
        route.nextIndex = message.index + 1
        route.renderer.send({ ...message, channel: route.local })
        return
      }
      case 'stream-end': {
        const route = this.#streams.get(message.channel)
        if (!route) return
        this.#streams.delete(message.channel)
        route.renderer.send({ ...message, channel: route.local })
        return
      }
    }
  }

  /** The backend exited: fail everything in flight. A restarted backend starts clean. */
  backendDown(): void {
    for (const route of this.#requests.values()) {
      route.renderer.send({
        kind: 'response',
        id: route.local,
        result: { ok: false, error: unavailable },
      })
    }
    for (const route of this.#streams.values()) {
      route.renderer.send({
        kind: 'stream-end',
        channel: route.local,
        index: route.nextIndex,
        error: unavailable,
      })
    }
    this.#requests.clear()
    this.#streams.clear()
  }

  /** The window closed or navigated: its client is gone, so drop its routes. */
  rendererGone(rendererId: number): void {
    for (const [id, route] of this.#requests) {
      if (route.renderer.id === rendererId) this.#requests.delete(id)
    }
    for (const [channel, route] of this.#streams) {
      if (route.renderer.id !== rendererId) continue
      this.#streams.delete(channel)
      this.#backend.send({ kind: 'unsubscribe', channel })
    }
  }

  #findStream(renderer: RendererLink, local: number): number | undefined {
    for (const [channel, route] of this.#streams) {
      if (route.renderer.id === renderer.id && route.local === local) return channel
    }
    return undefined
  }
}
