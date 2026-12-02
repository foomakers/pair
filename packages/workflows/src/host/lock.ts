import { record } from '../engine'

/** Runs one state-file transaction at a time per run: parallel steps share the run's `state.json`. */
export const transactions = new WeakMap<object, Promise<unknown>>()
export function serialized<T>(run: object, task: () => Promise<T>): Promise<T> {
  const current = (transactions.get(run) ?? Promise.resolve()).then(task)
  transactions.set(
    run,
    current.catch(() => undefined),
  )
  return current
}

export const recordLocked = (...args: Parameters<typeof record>) =>
  serialized(args[0], () => record(...args))
