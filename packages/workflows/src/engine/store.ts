import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { firstWordBeyond, type KindName, type Step, type Workflow } from '../grammar'
import { parsePlan } from './plan-source'
import { MAX_HANDOFF_WORDS, type StepResult } from '../kinds'
import { migrateTelemetryStatuses } from '../telemetry/legacy-status'
import { historicalInstance, isLegacyLedgerName } from '../telemetry/history-format'
import {
  type EngineOutcome,
  FROZEN_WORKFLOW,
  type FindingCounts,
  type RunDirectory,
  type RunFiles,
  type RunIdentity,
  type RunStateFile,
  STATE_FILE,
  STATE_SCHEMA_VERSION,
  TELEMETRY_FILE,
} from './types'

export const hashOf = (text: string): string =>
  `sha256:${createHash('sha256').update(text).digest('hex')}`

export function existingMode(files: RunFiles, path: string): number | undefined {
  if (files.chmod === undefined || !files.existsSync(path)) return undefined
  return files.statSync?.(path).mode
}

/** Temp file, then rename: a reader never sees half a file. */
export async function writeAtomic(
  files: RunFiles,
  path: string,
  content: string,
  { preserveMode = false }: { preserveMode?: boolean } = {},
): Promise<void> {
  const temp = `${path}.tmp`
  const mode = preserveMode ? existingMode(files, path) : undefined
  await files.writeFile(temp, content)
  try {
    if (mode !== undefined) await files.chmod?.(temp, mode & 0o777)
    await files.rename(temp, path)
  } catch (error) {
    if (mode !== undefined) await files.unlink?.(temp).catch(() => undefined)
    throw error
  }
}

export const writeState = (run: RunDirectory, state: RunStateFile): Promise<void> =>
  writeAtomic(run.files, join(run.dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, {
    preserveMode: true,
  })

export async function ensureInstance(
  run: RunDirectory,
  state: RunStateFile,
): Promise<RunStateFile> {
  if (state.instanceId !== undefined) return state
  const identified = withRunInstance(state, run)
  await writeState(run, identified)
  return identified
}

export function withRunInstance(state: RunStateFile, run: RunDirectory): RunStateFile {
  if (state.instanceId !== undefined) return state
  try {
    const path = run.telemetryRoot === undefined ? undefined : legacyLedgerPath(run)
    if (path !== undefined) {
      const instanceId = historicalInstance(
        basename(run.dir),
        'current',
        hashOf(run.files.readFileSync(path)),
      )
      return { ...state, instanceId }
    }
  } catch {
    // Unreadable optional telemetry is reported by the writer when enabled.
  }
  return { ...state, instanceId: randomUUID() }
}

export function legacyLedgerPath(run: RunDirectory) {
  const canonical = join(run.dir, TELEMETRY_FILE)
  if (run.files.existsSync(canonical)) return canonical
  const candidates =
    run.files
      .readdirSync?.(run.dir)
      .filter(entry => entry.isFile() && isLegacyLedgerName(entry.name)) ?? []
  if (candidates.length > 1) throw new Error('multiple legacy ledgers for one active run')
  return candidates[0] === undefined ? undefined : join(run.dir, candidates[0].name)
}

export function readState(run: RunDirectory): RunStateFile | undefined {
  const path = join(run.dir, STATE_FILE)
  if (!run.files.existsSync(path)) return undefined
  const state = JSON.parse(run.files.readFileSync(path)) as RunStateFile
  if (state.schemaVersion !== STATE_SCHEMA_VERSION)
    throw new Error(
      `run-state-unreadable: ${path} has schema version ${JSON.stringify(state.schemaVersion)}, ` +
        `this version reads ${String(STATE_SCHEMA_VERSION)} — start over with --restart`,
    )
  return state
}

export function findingCountsOf(
  run: RunDirectory,
  id: string,
  round?: number,
): FindingCounts | undefined {
  const state = readState(run)
  const step = state?.steps[id]
  if (round === undefined) return step?.findingCounts
  return (
    state?.findingCounts?.[id]?.[round] ?? (step?.round === round ? step.findingCounts : undefined)
  )
}

export async function migrateStateStatuses(
  run: RunDirectory,
  state: RunStateFile,
): Promise<RunStateFile> {
  const legacyStatus: string = 'needs-human'
  const legacy = Object.entries(state.steps).filter(([, step]) => step.state === legacyStatus)
  if (legacy.length === 0) return state
  const steps = { ...state.steps }
  for (const [id, step] of legacy) steps[id] = { ...step, state: 'needs-decision' }
  const migrated = { ...state, steps }
  await writeState(run, migrated)
  return migrated
}

export function legacyTelemetryReplacement(files: RunFiles, path: string): string | undefined {
  let text: string
  try {
    if (!files.existsSync(path)) return undefined
    text = files.readFileSync(path)
  } catch {
    // Optional telemetry that cannot be read has no status we can migrate.
    return undefined
  }
  const migrated = migrateTelemetryStatuses(text)
  return migrated === text ? undefined : migrated
}

export function hasLegacyRunTelemetry(run: RunDirectory): boolean {
  return legacyTelemetryReplacement(run.files, join(run.dir, TELEMETRY_FILE)) !== undefined
}

/** Re-read and replace legacy telemetry while the caller holds the run lock. */
export async function migrateRunTelemetry(run: RunDirectory): Promise<string | undefined> {
  const path = join(run.dir, TELEMETRY_FILE)
  const replacement = legacyTelemetryReplacement(run.files, path)
  if (replacement === undefined) return undefined
  try {
    await writeAtomic(run.files, path, replacement, { preserveMode: true })
  } catch (error) {
    return `telemetry was not written: ${String(error)} — the run goes on without it`
  }
  return undefined
}

export function requireState(run: RunDirectory): RunStateFile {
  const state = readState(run)
  if (state === undefined) throw new Error(`run-not-started: no ${STATE_FILE} in ${run.dir}`)
  return state
}

export function identityOf(run: RunDirectory): RunIdentity {
  const { workflow, card } = requireState(run)
  return { run: basename(run.dir), workflow: workflow.name, card }
}

export async function escalationCommentTarget(
  run: RunDirectory,
  { id, round, status }: EngineOutcome,
): Promise<{ card: string; marker: string }> {
  const { card, instanceId } = await ensureInstance(run, requireState(run))
  const key = hashOf(JSON.stringify([instanceId, id, round, status]))
  return { card, marker: `<!-- pair:workflow-escalation ${key} -->` }
}

/** The run's plan: the one the host holds, else the frozen copy, parsed. It was valid when `start` froze it. */
export function frozenWorkflow(run: RunDirectory): Workflow {
  if (run.plan !== undefined) return run.plan
  const path = join(run.dir, FROZEN_WORKFLOW)
  const text = run.files.readFileSync(path)
  const { workflow, errors } = parsePlan(
    text,
    join(run.dir, `${requireState(run).workflow.name}.yaml`),
  )
  if (workflow === undefined)
    throw new Error(`run-state-unreadable: ${path}: ${errors[0]?.problem ?? 'invalid'}`)
  return workflow
}

/** The step `stepId` names (`id` or `loop/id`), with its loop; a loop itself is not launchable. */
export function launchable(
  run: RunDirectory,
  stepId: string,
): { step: Step & { kind: KindName }; outer: Step | undefined; childId: string | undefined } {
  const steps = frozenWorkflow(run).steps
  const direct = steps.find(one => one.id === stepId)
  const outer = direct ?? steps.find(one => one.kind === 'loop' && stepId.startsWith(`${one.id}/`))
  const childId = direct || !outer ? undefined : stepId.slice(outer.id.length + 1)
  const step = childId === undefined ? outer : outer?.steps?.find(one => one.id === childId)
  if (step === undefined) throw new Error(`step-unknown: ${stepId} is not a step of ${run.dir}`)
  if (step.kind === 'loop')
    throw new Error(`step-unknown: ${stepId} is a loop, not a launchable step`)
  return { step: step as Step & { kind: KindName }, outer, childId }
}

export const resultDir = (run: RunDirectory, stepId: string, round: number | undefined): string =>
  join(run.dir, 'steps', stepId, ...(round === undefined ? [] : [`round-${round}`]))

export function boundedHandoff(result: StepResult): StepResult {
  const { handoff } = result
  if (handoff === undefined) return result
  const end = firstWordBeyond(handoff, MAX_HANDOFF_WORDS)
  if (end === undefined) return result
  return {
    ...result,
    handoff: `${handoff.slice(0, end).trimEnd()}\n\n*Handoff truncated after ${MAX_HANDOFF_WORDS} words.*\n`,
  }
}

/** `steps/<id>[/round-n]/result.json` and the optional handoff and raw output. */
export async function writeResult(
  run: RunDirectory,
  dir: string,
  settled: StepResult,
  output: string | undefined,
): Promise<void> {
  await run.files.mkdir(dir, { recursive: true })
  if (output !== undefined) await run.files.writeFile(join(dir, 'output.log'), output)
  const path = join(dir, 'handoff.md')
  if (settled.handoff !== undefined) await writeAtomic(run.files, path, settled.handoff)
  else if (run.files.existsSync(path)) {
    if (run.files.unlink === undefined) await writeAtomic(run.files, path, '')
    else await run.files.unlink(path)
  }
  await writeAtomic(run.files, join(dir, 'result.json'), `${JSON.stringify(settled, null, 2)}\n`)
}
