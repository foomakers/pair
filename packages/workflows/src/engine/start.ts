import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { type Workflow } from '../grammar'
import { historicalInstance, isLegacyLedgerName, readLedger } from '../telemetry/history-format'
import { startPlan } from './plan-source'
import { configurationRecord, loopMax } from './configuration'
import { resume, returnedLoop } from './resume'
import { hashOf, legacyLedgerPath, readState, writeAtomic, writeState } from './store'
import {
  FROZEN_CONFIGURATION,
  FROZEN_WORKFLOW,
  type RunDirectory,
  type RunStateFile,
  STATE_FILE,
  STATE_SCHEMA_VERSION,
  type StartOptions,
  type Started,
  TELEMETRY_FILE,
} from './types'

function legacyArchiveState(run: RunDirectory): string | undefined {
  try {
    const ledger = legacyLedgerPath(run)
    if (ledger === undefined) return undefined
    const state = JSON.parse(run.files.readFileSync(join(run.dir, STATE_FILE))) as Record<
      string,
      unknown
    > | null
    if (state === null || typeof state !== 'object' || Array.isArray(state)) return undefined
    if (state['instanceId'] !== undefined) return undefined
    const { run: id, sha256 } = readLedger(Buffer.from(run.files.readFileSync(ledger)))
    if (id !== basename(run.dir)) return undefined
    return `${JSON.stringify({ ...state, instanceId: historicalInstance(id, 'current', sha256) }, null, 2)}\n`
  } catch {
    // Restart also archives unreadable state and telemetry as-is.
    return undefined
  }
}

export async function archive(run: RunDirectory, now: Date): Promise<void> {
  const target = join(run.dir, 'archive', now.toISOString().replace(/[:.]/g, '-'))
  const state = legacyArchiveState(run)
  if (state !== undefined)
    await writeAtomic(run.files, join(run.dir, STATE_FILE), state, { preserveMode: true })
  await run.files.mkdir(target, { recursive: true })
  const variants = run.files
    .readdirSync?.(run.dir)
    .filter(
      entry => entry.isFile() && entry.name !== TELEMETRY_FILE && isLegacyLedgerName(entry.name),
    )
    .map(entry => entry.name)
  for (const name of [
    STATE_FILE,
    FROZEN_WORKFLOW,
    FROZEN_CONFIGURATION,
    'configuration-history',
    TELEMETRY_FILE,
    ...(variants ?? []),
    'steps',
  ]) {
    const from = join(run.dir, name)
    if (run.files.existsSync(from)) await run.files.rename(from, join(target, name))
  }
}

/** The state of a run that has not launched anything. */
export function initialState(
  workflow: Workflow,
  text: string,
  options: StartOptions,
  telemetryRoot?: string,
): RunStateFile {
  const { configuration, gateTimeoutFallback } = options
  const { telemetryDirectory } = workflow
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    workflow: { name: workflow.name, hash: hashOf(text) },
    card: options.card,
    ...(telemetryRoot !== undefined && { instanceId: randomUUID() }),
    ...(telemetryDirectory !== undefined && { telemetryDirectory }),
    ...(options.cardLabels !== undefined && { cardLabels: options.cardLabels }),
    ...(configuration !== undefined && { configuration: configurationRecord(configuration) }),
    ...(gateTimeoutFallback !== undefined && { gateTimeoutFallback }),
    steps: Object.fromEntries(
      workflow.steps.flatMap(step => [
        [step.id, { state: 'pending' as const }],
        ...(step.steps ?? []).map(
          child => [`${step.id}/${child.id}`, { state: 'pending' as const }] as const,
        ),
      ]),
    ),
    ...(workflow.steps.some(step => step.kind === 'loop') && {
      loops: Object.fromEntries(
        workflow.steps
          .filter(step => step.kind === 'loop')
          .map(step => [
            step.id,
            {
              round: 1,
              max: loopMax(configuration?.text, step) + (returnedLoop(workflow, step.id) ? 1 : 0),
              ...(returnedLoop(workflow, step.id) && { validationReturn: true }),
            },
          ]),
      ),
      latest: {},
    }),
  }
}

/**
 * Opens the run: on an empty directory it freezes the workflow and writes the initial state; on an
 * existing one it resumes from the first step that is not `ok`. `source.text` is a validated workflow.
 */
export async function start(
  run: RunDirectory,
  source: { readonly text: string; readonly file: string },
  options: StartOptions,
): Promise<Started> {
  // Restart bypasses resume validation, so unreadable state can still be archived.
  const existing = options.restart === true ? undefined : readState(run)
  if (existing !== undefined) return resume(run, existing, source, options)
  if (options.moreRounds !== undefined)
    throw new Error('more-rounds-invalid: no parked loop exists')
  const { workflow, errors } = startPlan(run, source.text, source.file)
  if (workflow === undefined)
    throw new Error(`workflow-invalid: ${errors[0]?.problem ?? source.file}`)
  if (run.files.existsSync(join(run.dir, STATE_FILE))) await archive(run, options.now ?? new Date())
  await run.files.mkdir(run.dir, { recursive: true })
  await writeAtomic(run.files, join(run.dir, FROZEN_WORKFLOW), source.text)
  const { configuration } = options
  if (configuration !== undefined)
    await writeAtomic(run.files, join(run.dir, FROZEN_CONFIGURATION), configuration.text)
  await writeState(run, initialState(workflow, source.text, options, run.telemetryRoot))
  return { status: 'started', warnings: [] }
}
