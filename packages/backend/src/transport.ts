/**
 * How the backend talks to its host. In the app this wraps Electron's `MessagePortMain`;
 * the backend itself never imports Electron, so another shell or a test can host it.
 */
export interface Transport {
  send(message: unknown): void
  /** With the ports a message brought, if any. */
  onMessage(handler: (message: unknown, ports?: MessagePortLike[]) => void): void
  onClose(handler: () => void): void
  close(): void
}

/** The subset of Electron's `MessagePortMain` the backend uses. */
export interface MessagePortLike {
  postMessage(message: unknown): void
  on(
    event: 'message',
    listener: (event: { data: unknown; ports?: MessagePortLike[] }) => void,
  ): void
  on(event: 'close', listener: () => void): void
  start(): void
  close(): void
}

export function transportFromPort(port: MessagePortLike): Transport {
  return {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => port.on('message', (event) => handler(event.data, event.ports)),
    onClose: (handler) => port.on('close', handler),
    close: () => port.close(),
  }
}
