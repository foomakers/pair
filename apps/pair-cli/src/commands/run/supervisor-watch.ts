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

const DIRECTIVES = ['retry', 'continue', 'wait', 'kill', 'park']

const timeout = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref())

type Block = {
  event: SupervisorEvent
  resolve: (directive: Directive | undefined) => void
}

interface State {
  readonly queue: ReturnType<typeof createEventQueue>
  readonly stats: {
    events: number
    applied: number
    refused: number
    notes: number
    relaunches: number
    down: boolean
  }
  current?: { step: string; kind: string }
  handle?: { kill: () => void; acknowledge: () => void }
  pending?: Directive
  block?: Block
  ended: boolean
  session?: Promise<void>
  serial: Promise<unknown>
}

function emitter(options: WatcherOptions, state: State) {
  return (event: WatchEvent) => {
    state.stats.events++
    if (event.event === 'step-start' && event.step)
      state.current = { step: event.step, kind: options.stepKind(event.step) }
    if (event.event === 'step-end') delete state.current
    state.queue.push(event)
  }
}

/** Where a directive lands: the block event being held, or the step now running. */
function applier(options: WatcherOptions, state: State, waiting: Block | undefined) {
  return async (directive: Directive) => {
    if (waiting) {
      if (directive.do === 'wait')
        await options.wait(String(directive['for']), waiting.event.run.step)
      delete state.block
      waiting.resolve(directive)
      return
    }
    state.pending = directive
    if (directive.do === 'kill') state.handle?.kill()
    else state.handle?.acknowledge()
  }
}

function answerer(options: WatcherOptions, state: State, emit: (event: WatchEvent) => void) {
  const record = async (
    entry: { directive: Record<string, unknown>; result: string },
    block?: SupervisorEvent,
  ) => {
    await options.append(entry, block)
    const ok = entry.result === 'applied'
    state.stats[ok ? 'applied' : 'refused']++
    emit({
      event: ok ? 'applied' : 'refused',
      directive: String(entry.directive['do']),
      ...(!ok && { reason: entry.result.replace(/^refused: /, '') }),
    })
  }
  return async (name: string, input: unknown): Promise<string> => {
    const waiting = state.block
    const step = waiting?.event.run.step ?? state.current?.step
    if (step === undefined) {
      const result = 'refused: no active step'
      await record({ directive: { do: name }, result })
      return result
    }
    return createDirectiveHandler({
      stepKind: options.stepKind(step),
      budget: options.budget(),
      allowed: waiting?.event.event === 'exhausted' ? ['kill'] : DIRECTIVES,
      ...(options.isSafePrompt && { isSafePrompt: options.isSafePrompt }),
      apply: applier(options, state, waiting),
      append: entry => record(entry, waiting?.event),
    })(name, input)
  }
}

/** The supervisor session, relaunched when it ends early, until the run ends or the cap is hit. */
async function keepAlive(options: WatcherOptions, state: State, handle: Handler) {
  for (;;) {
    try {
      await options.launch({ handle, history: options.history() })
    } catch {
      // a crash is handled like an early exit: relaunch below
    }
    state.queue.cancelWaiting()
    if (state.ended) return
    if (state.stats.relaunches >= options.maxRelaunches) {
      state.stats.down = true
      state.block?.resolve(undefined)
      delete state.block
      return
    }
    state.stats.relaunches++
  }
}

function watchTools(options: WatcherOptions, state: State, answer: Handler) {
  return createWatchHandler({
    queue: state.queue,
    note: async text => {
      await options.note(text)
      state.stats.notes++
    },
    directives: (name, input) => {
      const request = state.serial.then(() => answer(name, input))
      state.serial = request.catch(() => undefined)
      return request
    },
  })
}

function blockHandlers(options: WatcherOptions, state: State, emit: ReturnType<typeof emitter>) {
  return {
    /** A block listed in `on`: the watcher gets it as an event and answers through its tools. */
    supervise: async (event: SupervisorEvent): Promise<unknown> => {
      if (state.stats.down || state.ended) return undefined
      const directive = new Promise<Directive | undefined>(resolve => {
        state.block = { event, resolve }
      })
      emit({ event: event.event, step: event.run.step, diagnosis: event.diagnosis })
      const result = await Promise.race([
        directive,
        timeout(options.blockWaitMs).then(() => undefined),
      ])
      delete state.block
      return result
    },
    /** A directive sent without a block, applied now that the step has an outcome. */
    takeProactive: async (): Promise<unknown> => {
      const directive = state.pending
      delete state.pending
      if (directive?.do === 'wait' && state.current)
        await options.wait(String(directive['for']), state.current.step)
      return directive
    },
    finish: async (outcome: Record<string, unknown>) => {
      state.ended = true
      emit({ event: 'run-end', ...outcome })
      state.queue.close()
      if (state.session) await Promise.race([state.session, timeout(options.graceMs)])
      options.stop?.()
      return { ...state.stats }
    },
  }
}

/** Watch mode: one supervisor session for the whole run; every action still goes through the host. */
export function createWatcher(options: WatcherOptions) {
  const state: State = {
    queue: createEventQueue(),
    stats: { events: 0, applied: 0, refused: 0, notes: 0, relaunches: 0, down: false },
    ended: false,
    serial: Promise.resolve(),
  }
  const emit = emitter(options, state)
  const answer = answerer(options, state, emit)
  const tools = watchTools(options, state, answer)
  return {
    emit,
    start: () => {
      state.session = keepAlive(options, state, tools)
    },
    stallWatch: (step: string): StallWatch => ({
      onStall: () => emit({ event: 'stall', step }),
      bind: bound => {
        state.handle = bound
      },
    }),
    ...blockHandlers(options, state, emit),
  }
}
