// Entry point of an extension's `utilityProcess`. Main sends one message carrying the port to
// the backend; everything after that goes over the port. stdout and stderr go to the logs.
import type { MessagePortLike } from '../../transport.ts'
import { runExtensionHost } from './runtime.ts'

interface ParentPortLike {
  once(event: 'message', listener: (event: { ports: MessagePortLike[] }) => void): void
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort
if (!parentPort) throw new Error('The extension host must run in an Electron utilityProcess')

parentPort.once('message', ({ ports }) => {
  const port = ports[0]
  if (!port) throw new Error('Main did not send a MessagePort')
  // The app has gone, or has no more use for this process.
  port.on('close', () => process.exit(0))
  runExtensionHost(port)
  port.start()
})
