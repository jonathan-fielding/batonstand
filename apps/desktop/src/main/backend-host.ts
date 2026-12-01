import { createLineWriter, formatLine, type LogSink } from '@batonstand/logger'
import {
  BackendReadyMessage,
  type BackendStatus,
  type ClientMessage,
  HostCallMessage,
  type HostResultMessage,
} from '@batonstand/protocol'
import {
  MessageChannelMain,
  type MessagePortMain,
  type UtilityProcess,
  utilityProcess,
} from 'electron'
import { RestartPolicy } from './restart-policy.ts'

export interface BackendHostOptions {
  /** Path to the built backend entry (`out/main/backend.js`). */
  entryPath: string
  /** Command-line arguments for the backend, such as `--data-dir=…`. */
  args?: string[]
  /** Where the backend's stdout and stderr go (`backend.log`), with a line per start and exit. */
  output?: LogSink
  /** Also copy the backend's output to main's stdout (dev mode). */
  echoOutput?: boolean
  /** Answers the backend's host calls (secrets, …). */
  onHostCall?: (message: HostCallMessage) => HostResultMessage | Promise<HostResultMessage>
  /** A backend that hasn't said it's ready by then is killed and counted as a crash. */
  startTimeoutMs?: number
  policy?: RestartPolicy
}

interface Instance {
  child: UtilityProcess
  port: MessagePortMain
  startTimer: NodeJS.Timeout | undefined
  timedOut: boolean
  /** Window traffic that came before the backend was ready, to send once it is. */
  waiting: ClientMessage[]
  /** Set when main stops this instance on purpose, so its exit isn't a crash. */
  expectedExit: boolean
}

type StatusListener = (status: BackendStatus) => void
type MessageListener = (message: unknown) => void

/** Runs the backend in a `utilityProcess` and restarts it with backoff when it crashes. */
export class BackendHost {
  readonly #entryPath: string
  readonly #args: string[]
  readonly #output: LogSink | undefined
  readonly #echoOutput: boolean
  readonly #onHostCall: BackendHostOptions['onHostCall']
  readonly #startTimeoutMs: number
  readonly #policy: RestartPolicy
  readonly #listeners = new Set<StatusListener>()
  readonly #messageListeners = new Set<MessageListener>()
  #status: BackendStatus = { state: 'stopped' }
  #instance: Instance | undefined
  #restartTimer: NodeJS.Timeout | undefined
  #attempt = 0

  constructor(options: BackendHostOptions) {
    this.#entryPath = options.entryPath
    this.#args = options.args ?? []
    this.#output = options.output
    this.#echoOutput = options.echoOutput ?? false
    this.#onHostCall = options.onHostCall
    this.#startTimeoutMs = options.startTimeoutMs ?? 15_000
    this.#policy = options.policy ?? new RestartPolicy()
  }

  get status(): BackendStatus {
    return this.#status
  }

  onStatus(listener: StatusListener): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Window traffic from the running backend (not `ready` or host calls). Unvalidated. */
  onMessage(listener: MessageListener): () => void {
    this.#messageListeners.add(listener)
    return () => this.#messageListeners.delete(listener)
  }

  /** Sends news of main's own, and any ports with it, if the backend is running. */
  post(message: unknown, ports: MessagePortMain[] = []): boolean {
    if (this.#status.state !== 'running' || !this.#instance) return false
    this.#instance.port.postMessage(message, ports)
    return true
  }

  /**
   * Sends to the backend, holding the message while it starts: the window opens, and asks for
   * what it shows, before the backend is ready. A backend that exits first takes what it held
   * with it. Returns false when there's no backend to send to.
   */
  send(message: ClientMessage): boolean {
    if (!this.#instance) return false
    if (this.#status.state === 'starting') this.#instance.waiting.push(message)
    else if (this.#status.state === 'running') this.#instance.port.postMessage(message)
    else return false
    return true
  }

  start(): void {
    if (this.#instance || this.#restartTimer) return
    this.#spawn()
  }

  /** Starts a fresh backend with a clean crash history (the error screen's Restart button). */
  restart(): void {
    this.#policy.reset()
    this.#teardown()
    this.#spawn()
  }

  stop(): void {
    this.#teardown()
    this.#setStatus({ state: 'stopped' })
  }

  /**
   * Stops the backend and gives it up to `timeoutMs` to save its work (terminal histories),
   * let extensions finish (they have 5 seconds) and exit by itself: it does when its
   * connection closes.
   */
  async shutdown(timeoutMs = 6500): Promise<void> {
    clearTimeout(this.#restartTimer)
    this.#restartTimer = undefined
    const instance = this.#instance
    if (instance) {
      instance.expectedExit = true
      clearTimeout(instance.startTimer)
      const exited = new Promise<void>((resolve) => instance.child.once('exit', () => resolve()))
      instance.port.close()
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        }),
      ])
      clearTimeout(timer)
    }
    this.stop()
  }

  #teardown(): void {
    clearTimeout(this.#restartTimer)
    this.#restartTimer = undefined
    const instance = this.#instance
    if (!instance) return
    instance.expectedExit = true
    clearTimeout(instance.startTimer)
    instance.port.close()
    instance.child.kill()
    this.#instance = undefined
  }

  #spawn(): void {
    this.#attempt += 1
    this.#setStatus({ state: 'starting', attempt: this.#attempt })

    const child = utilityProcess.fork(this.#entryPath, this.#args, {
      serviceName: 'Batonstand Backend',
      stdio: 'pipe',
    })
    const flushOutput = this.#captureOutput(child)
    const { port1, port2 } = new MessageChannelMain()
    const instance: Instance = {
      child,
      port: port1,
      startTimer: undefined,
      timedOut: false,
      waiting: [],
      expectedExit: false,
    }
    this.#instance = instance

    instance.startTimer = setTimeout(() => {
      instance.timedOut = true
      child.kill()
    }, this.#startTimeoutMs)

    port1.on('message', ({ data }) => this.#onMessage(instance, data))
    port1.start()
    child.once('exit', (code) => {
      flushOutput()
      this.#output?.write(formatLine('info', [`--- backend exited (code ${code}) ---`]))
      this.#onExit(instance, code)
    })
    child.postMessage({ type: 'backend/connect' }, [port2])
  }

  /** Sends the child's stdout and stderr to `backend.log`. Returns a function that flushes it. */
  #captureOutput(child: UtilityProcess): () => void {
    const sink = this.#output
    this.#output?.write(formatLine('info', [`--- backend starting (attempt ${this.#attempt}) ---`]))
    const streams = [
      { stream: child.stdout, label: 'stdout', echo: process.stdout },
      { stream: child.stderr, label: 'stderr', echo: process.stderr },
    ]
    const writers = streams.map(({ stream, label, echo }) => {
      const writer = sink ? createLineWriter(sink, label) : undefined
      stream?.on('data', (chunk: Buffer) => {
        writer?.push(chunk)
        if (this.#echoOutput) echo.write(chunk)
      })
      return writer
    })
    return () => {
      for (const writer of writers) writer?.flush()
    }
  }

  #onMessage(instance: Instance, data: unknown): void {
    if (instance !== this.#instance) return
    const ready = BackendReadyMessage.safeParse(data)
    if (ready.success) {
      clearTimeout(instance.startTimer)
      for (const message of instance.waiting.splice(0)) instance.port.postMessage(message)
      this.#setStatus({ state: 'running', pid: ready.data.pid })
      return
    }
    if (this.#status.state !== 'running') return
    const hostCall = HostCallMessage.safeParse(data)
    if (hostCall.success) {
      // Reply on this instance's port: a restarted backend must not get an old reply.
      const reply = this.#onHostCall?.(hostCall.data) ?? {
        kind: 'host-result',
        id: hostCall.data.id,
        result: {
          ok: false,
          error: { code: 'unknown_command', message: 'Main has no host calls' },
        },
      }
      if (!(reply instanceof Promise)) instance.port.postMessage(reply)
      else {
        void reply.then((done) => {
          // Not to a backend that has gone meanwhile.
          if (instance === this.#instance) instance.port.postMessage(done)
        })
      }
      return
    }
    for (const listener of this.#messageListeners) listener(data)
  }

  #onExit(instance: Instance, code: number): void {
    clearTimeout(instance.startTimer)
    if (instance.expectedExit || instance !== this.#instance) return
    this.#instance = undefined
    instance.port.close()

    const decision = this.#policy.recordCrash({
      at: Date.now(),
      exitCode: instance.timedOut ? null : code,
      reason: instance.timedOut ? 'start-timeout' : 'exited',
    })
    const crashes = this.#policy.recentCrashes
    console.error(`[backend] exited (code ${code}); ${decision.action}`)

    if (decision.action === 'give-up') {
      this.#setStatus({ state: 'failed', crashes })
      return
    }
    this.#setStatus({ state: 'restarting', delayMs: decision.delayMs, crashes })
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = undefined
      this.#spawn()
    }, decision.delayMs)
  }

  #setStatus(status: BackendStatus): void {
    this.#status = status
    if (status.state === 'running') console.log(`[backend] running (pid ${status.pid})`)
    for (const listener of this.#listeners) listener(status)
  }
}
