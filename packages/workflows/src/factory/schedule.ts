import { Cron } from 'croner'

export interface FactorySchedule {
  readonly cron: string
  readonly timezone?: string
  readonly 'max-delay-minutes'?: number
  readonly frequencyMinutes?: number
  readonly durationMinutes?: number
}

export interface FactoryScheduleState {
  readonly now: number
  readonly lastStartedAt?: number
  readonly lock: 'free' | 'running' | 'locked'
}

export type FactoryScheduleDecision =
  | {
      readonly kind: 'start'
      readonly scheduledAt: number
      readonly nextAt: number
      readonly stopAt?: number
    }
  | {
      readonly kind: 'skip'
      readonly reason: 'not due' | 'too soon' | 'already running' | 'locked' | 'missed'
      readonly nextAt: number
    }

function skipReason(
  schedule: FactorySchedule,
  state: FactoryScheduleState,
  scheduledAt: number,
  missed: boolean,
): Extract<FactoryScheduleDecision, { kind: 'skip' }>['reason'] | undefined {
  if (state.lastStartedAt !== undefined && state.lastStartedAt >= scheduledAt) return 'not due'
  if (missed) return 'missed'
  if (state.lock === 'running') return 'already running'
  if (
    state.lastStartedAt !== undefined &&
    state.now - state.lastStartedAt < (schedule.frequencyMinutes ?? 0) * 60_000
  )
    return 'too soon'
  if (state.lock === 'locked') return 'locked'
  return undefined
}

export function factoryScheduleDecision(
  schedule: FactorySchedule,
  state: FactoryScheduleState,
): FactoryScheduleDecision {
  const cron = new Cron(
    schedule.cron,
    schedule.timezone === undefined ? {} : { timezone: schedule.timezone },
  )
  const previous = cron.previousRuns(1, new Date(state.now + 1))[0]
  const next = cron.nextRun(new Date(state.now))
  if (previous === undefined || next === null) throw new Error('Cron has no surrounding occurrence')
  const scheduledAt = previous.getTime()
  const nextAt = next.getTime()
  const stopAt =
    schedule.durationMinutes === undefined
      ? undefined
      : scheduledAt + schedule.durationMinutes * 60_000
  const missed =
    state.now >= (stopAt ?? Infinity) ||
    state.now - scheduledAt > (schedule['max-delay-minutes'] ?? 60) * 60_000
  const reason = skipReason(schedule, state, scheduledAt, missed)
  if (reason !== undefined) return { kind: 'skip', reason, nextAt }
  return {
    kind: 'start',
    scheduledAt,
    nextAt,
    ...(stopAt !== undefined && { stopAt }),
  }
}
