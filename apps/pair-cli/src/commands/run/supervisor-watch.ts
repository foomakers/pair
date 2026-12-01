import { createEventQueue, type SupervisorEvent, type WatchEvent } from '@pair/workflows'
import { createDirectiveHandler, createWatchHandler } from '@pair/workflows/supervisor'
import type { StallWatch } from './spawn'

type Directive = Record<string, unknown> & { do: string }
type Handler = (name: string, input: unknown) => Promise<string>

export interface WatchSession {
  readonly handle: Handler
  readonly history: unknown[]
}

export interface WatcherOptions {
  /** Directives left in the run's `max` budget (the same budget as on-demand). */
  readonly budget: () => number
  readonly stepKind: (step: string) => string
  readonly isSafePrompt?: (prompt: string) => boolean
  /** Durable decision log (`events.jsonl`); `block` is set when the directive answers a block event. */
  readonly append: (
    entry: { directive: Record<string, unknown>; result: string },
    block?: SupervisorEvent,
  ) => Promise<void>
  readonly note: (text: string) => Promise<void>
  /** Sleep for a `wait` directive, persisted by the host. */
  readonly wait: (duration: string, step: string) => Promise<void>
  readonly history: () => unknown[]
  /** One supervisor session; settles when it ends, by itself or by crashing. */
  readonly launch: (session: WatchSession) => Promise<void>
  /** How long the host holds a block event for a directive. */
  readonly blockWaitMs: number
  /** How long `finish` waits for the supervisor to stop after `run-end`. */
  readonly graceMs: number
  readonly maxRelaunches: number
  /** Stops the supervisor's process once it ignored `run-end`. */
  readonly stop?: () => void
}

const PROACTIVE = ['retry', 'continue', 'wait', 'kill', 'park']
const BLOCK = ['retry', 'continue', 'wait', 'kill', 'park']

const timeout = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref())

/** Watch mode: one supervisor session for the whole run; every action still goes through the host. */
export function createWatcher(options: WatcherOptions) {
  const queue = createEventQueue()
  const stats = { events: 0, applied: 0, refused: 0, notes: 0, relaunches: 0, down: false }
  let current: { step: string; kind: string } | undefined
  let handle: { kill: () => void; acknowledge: () => void } | undefined
  let pending: Directive | undefined
  let block:
    | { event: SupervisorEvent; allowed: string[]; resolve: (directive: Directive) => void }
    | undefined
  let ended = false
  let session: Promise<void> | undefined
  let serial = Promise.resolve()

  const emit = (event: WatchEvent) => {
    stats.events++
    if (event.event === 'step-start' && event.step)
      current = { step: event.step, kind: options.stepKind(event.step) }
    if (event.event === 'step-end') current = undefined
    queue.push(event)
  }

  const answer = async (name: string, input: unknown): Promise<string> => {
    const waiting = block
    const context = waiting ?? (current && { allowed: PROACTIVE, ...current })
    if (!context) {
      const result = 'refused: no active step'
      await options.append({ directive: { do: name }, result })
      stats.refused++
      emit({ event: 'refused', directive: name, reason: 'no active step' })
      return result
    }
    const kind = 'kind' in context ? context.kind : options.stepKind(context.event.run.step)
    const result = await createDirectiveHandler({
      stepKind: kind,
      budget: options.budget(),
      allowed: waiting?.event.event === 'exhausted' ? ['kill'] : context.allowed,
      ...(options.isSafePrompt && { isSafePrompt: options.isSafePrompt }),
      apply: async directive => {
        if (waiting) {
          if (directive.do === 'wait')
            await options.wait(String(directive['for']), waiting.event.run.step)
          block = undefined
          waiting.resolve(directive)
          return
        }
        pending = directive
        if (directive.do === 'kill') handle?.kill()
        else handle?.acknowledge()
      },
      append: async entry => {
        await options.append(entry, waiting?.event)
        const ok = entry.result === 'applied'
        stats[ok ? 'applied' : 'refused']++
        emit({
          event: ok ? 'applied' : 'refused',
          directive: String(entry.directive['do']),
          ...(!ok && { reason: entry.result.replace(/^refused: /, '') }),
        })
      },
    })(name, input)
    return result
  }

  const tools = createWatchHandler({
    queue,
    note: async text => {
      await options.note(text)
      stats.notes++
    },
    directives: (name, input) => {
      const request = serial.then(() => answer(name, input))
      serial = request.then(
        () => undefined,
        () => undefined,
      )
      return request
    },
  })

  const sessions = async () => {
    for (;;) {
      try {
        await options.launch({ handle: tools, history: options.history() })
      } catch {
        // a crash is handled like an early exit: relaunch below
      }
      if (ended) return
      if (stats.relaunches >= options.maxRelaunches) {
        stats.down = true
        const waiting = block
        block = undefined
        waiting?.resolve(undefined as never)
        return
      }
      stats.relaunches++
    }
  }

  return {
    emit,
    start: () => {
      session = sessions()
    },
    stallWatch: (step: string): StallWatch => ({
      onStall: () => emit({ event: 'stall', step }),
      bind: bound => {
        handle = bound
      },
    }),
    /** A block listed in `on`: the watcher gets it as an event and answers through its tools. */
    supervise: async (event: SupervisorEvent): Promise<unknown> => {
      if (stats.down || ended) return undefined
      const allowed = BLOCK
      const directive = new Promise<Directive | undefined>(resolve => {
        block = { event, allowed, resolve: resolve as never }
      })
      emit({ event: event.event, step: event.run.step, diagnosis: event.diagnosis })
      const result = await Promise.race([directive, timeout(options.blockWaitMs).then(() => undefined)])
      block = undefined
      return result
    },
    /** A directive sent without a block, applied now that the step has an outcome. */
    takeProactive: async (): Promise<unknown> => {
      const directive = pending
      pending = undefined
      if (directive?.do === 'wait' && current)
        await options.wait(String(directive['for']), current.step)
      return directive
    },
    finish: async (outcome: Record<string, unknown>) => {
      ended = true
      emit({ event: 'run-end', ...outcome })
      queue.close()
      if (session) await Promise.race([session, timeout(options.graceMs)])
      options.stop?.()
      return { ...stats }
    },
  }
}
