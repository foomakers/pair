import { join } from 'node:path'
import { assignmentFor, untilMax, type Step, type Workflow } from '../grammar'
import { parseFrozenConfiguration, type Configuration } from '../configuration'
import { frozenWorkflow, hashOf, writeAtomic } from './store'
import {
  FROZEN_CONFIGURATION,
  type RunDirectory,
  type RunStateFile,
  type StartOptions,
} from './types'

/** The frozen configuration of a run, when it has one. */
export function frozenConfiguration(run: RunDirectory): string | undefined {
  const path = join(run.dir, FROZEN_CONFIGURATION)
  return run.files.existsSync(path) ? run.files.readFileSync(path) : undefined
}

export function parsedFrozenConfiguration(run: RunDirectory) {
  const text = frozenConfiguration(run)
  return text === undefined
    ? undefined
    : parseFrozenConfiguration(text, join(run.dir, FROZEN_CONFIGURATION))
}

/** The host checks that the copy it froze still parses before it launches steps. */
export function effectiveConfiguration(run: RunDirectory): Configuration | undefined {
  const parsed = parsedFrozenConfiguration(run)
  if (parsed !== undefined && parsed.configuration === undefined) {
    const path = join(run.dir, FROZEN_CONFIGURATION)
    throw new Error(`run-state-unreadable: ${path}: ${parsed.errors[0]?.problem ?? 'invalid'}`)
  }
  return parsed?.configuration
}

export const configurationRecord = (c: NonNullable<StartOptions['configuration']>) => ({
  hash: hashOf(c.text),
  ...(c.override !== undefined && { override: c.override }),
})

export function loopMax(text: string | undefined, step: Step): number {
  if (text === undefined) return untilMax(step) ?? 1
  const parsed = parseFrozenConfiguration(text, 'configuration.yaml')
  if (parsed.configuration === undefined)
    throw new Error('run-state-unreadable: frozen configuration is invalid')
  return parsed.configuration.steps?.[step.id]?.max ?? untilMax(step) ?? 1
}

/** What a resume says when the configuration that resolves now is not the one the run froze. */
export function configurationWarnings(
  run: RunDirectory,
  state: RunStateFile,
  configuration: StartOptions['configuration'],
): string[] {
  if (configuration === undefined) return []
  if (state.configuration === undefined)
    return [
      'this run started with no configuration and keeps none — pass --reconfigure to apply the one that now resolves',
    ]
  return state.configuration.hash === hashOf(configuration.text)
    ? []
    : [
        `the configuration changed after this run started: the frozen copy in ${run.dir} is used — pass --reconfigure to replace it`,
      ]
}

/** `--reconfigure`: freezes the configuration that now resolves and re-bases the loops' max on it. */
export async function reconfigured(
  run: RunDirectory,
  state: RunStateFile,
  configuration: NonNullable<StartOptions['configuration']>,
): Promise<RunStateFile> {
  const current = join(run.dir, FROZEN_CONFIGURATION)
  if (run.files.existsSync(current)) {
    const text = run.files.readFileSync(current)
    const history = join(run.dir, 'configuration-history', hashOf(text))
    await run.files.mkdir(history, { recursive: true })
    await writeAtomic(run.files, join(history, FROZEN_CONFIGURATION), text)
  }
  await writeAtomic(run.files, current, configuration.text)
  const loops = Object.fromEntries(
    Object.entries(state.loops ?? {}).map(([id, loop]) => {
      const step = frozenWorkflow(run).steps.find(one => one.id === id)
      if (step === undefined) return [id, loop]
      const configuredMax = loopMax(configuration.text, step) + (loop.validationReturn ? 1 : 0)
      const activeGrant = !loop.exhausted && (loop.grants?.length ?? 0) > 0
      return [id, { ...loop, max: activeGrant ? Math.max(loop.max, configuredMax) : configuredMax }]
    }),
  )
  return {
    ...state,
    configuration: configurationRecord(configuration),
    ...(state.loops !== undefined && { loops }),
  }
}

/** The run must be of this card; a workflow edited since the start warns. */
export function workflowWarnings(
  run: RunDirectory,
  state: RunStateFile,
  source: { readonly text: string; readonly file: string },
  card: string,
): string[] {
  if (state.card !== card)
    throw new Error(
      `run-mismatch: ${run.dir} is the run of card ${state.card}, not of card ${card} — pass another --run-id`,
    )
  return hashOf(source.text) === state.workflow.hash
    ? []
    : [`${source.file} changed after this run started: the frozen copy in ${run.dir} is used`]
}

export const assignmentOf = (workflow: Workflow, step: Step, run?: RunDirectory) => {
  const configuration =
    run === undefined ? undefined : parsedFrozenConfiguration(run)?.configuration
  const assignment = assignmentFor(workflow, step, configuration)
  return assignment === undefined ? {} : { assignment }
}
