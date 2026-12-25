import { basename, dirname, join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import {
  FROZEN_WORKFLOW,
  STATE_FILE,
  STEP_STATUSES,
  hashOf,
  parseWorkflow,
  progress,
  requireState,
  stepSettled,
  writeAtomic,
  type RunProgress,
  type RunStateFile,
  type Workflow,
} from '@pair/workflows'
import { isPlainObject } from '@pair/workflows/cli'
import { parseEligibility } from './run-events'
import type { ConsoleSink, OutputMode } from './run-renderer'

export function checkpointVersion(fs: FileSystemService, runDir: string): string {
  const stat = fs.statSync(join(runDir, STATE_FILE))
  return `${stat.ino}:${stat.mtimeMs}:${stat.size}`
}

export const batchWaitDirectory = (runDir: string): string => join(runDir, 'batch-wait')

export function savedRunState(
  request: { readonly card: string; readonly restart: boolean },
  runDir: string,
  fs: FileSystemService,
): RunStateFile | undefined {
  const statePath = join(runDir, STATE_FILE)
  const source = join(runDir, FROZEN_WORKFLOW)
  if (request.restart || !fs.existsSync(statePath) || !fs.existsSync(source)) return undefined
  const state = JSON.parse(fs.readFileSync(statePath)) as RunStateFile
  return state.card === request.card ? state : undefined
}

export function savedWorkflow(
  request: { readonly card: string; readonly restart: boolean },
  runDir: string,
  fs: FileSystemService,
): { workflow: Workflow; state: RunStateFile } | undefined {
  const state = savedRunState(request, runDir, fs)
  if (state === undefined) return undefined
  const workflow = parseFrozenWorkflow(
    fs.readFileSync(join(runDir, FROZEN_WORKFLOW)),
    runDir,
    state,
  )
  return workflow === undefined ? undefined : { workflow, state }
}

function parseFrozenWorkflow(text: string, dir: string, state: RunStateFile): Workflow | undefined {
  return parseWorkflow(text, join(dir, `${state.workflow.name}.yaml`), true).workflow
}

const SAVED_STEP_STATES = new Set([
  ...STEP_STATUSES,
  'pending',
  'running',
  'skipped',
  'exhausted',
  'needs-human',
])

function progressState(fs: FileSystemService, dir: string): RunStateFile | undefined {
  const state = requireState({ files: fs, dir })
  if (
    !isPlainObject(state.steps) ||
    !Object.values(state.steps).every(
      record => isPlainObject(record) && SAVED_STEP_STATES.has(record.state),
    )
  )
    return undefined
  if (
    state.loops !== undefined &&
    (!isPlainObject(state.loops) ||
      !Object.values(state.loops).every(
        loop =>
          isPlainObject(loop) &&
          Number.isInteger(loop.round) &&
          loop.round > 0 &&
          Number.isInteger(loop.max) &&
          loop.round <= loop.max,
      ))
  )
    return undefined
  return state
}

function childProgressState(
  fs: FileSystemService,
  dir: string,
  workflow: RunStateFile['workflow'],
): RunStateFile | undefined {
  const { name, hash } = workflow
  const card = basename(dir).slice(name.length + 1)
  try {
    const state = progressState(fs, dir)
    if (
      state?.card !== card ||
      typeof state.fanoutChild !== 'string' ||
      state.workflow.name !== name ||
      state.workflow.hash !== hash
    )
      return undefined
    return hashOf(fs.readFileSync(join(dir, FROZEN_WORKFLOW))) === hash ? state : undefined
  } catch {
    return undefined
  }
}

function childProgressStates(
  fs: FileSystemService,
  dir: string,
  workflow: RunStateFile['workflow'],
) {
  const root = dirname(dir)
  const parent = basename(dir)
  const children: RunStateFile[] = []
  let entries: ReturnType<FileSystemService['readdirSync']>
  try {
    entries = fs.readdirSync(root)
  } catch {
    return children
  }
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      !entry.name.startsWith(`${workflow.name}-`) ||
      entry.name === parent
    )
      continue
    const state = childProgressState(fs, join(root, entry.name), workflow)
    if (state !== undefined) children.push(state)
  }
  return children
}

function savedProgress(
  fs: FileSystemService,
  dir: string,
  card: string,
  name: string,
): RunProgress | undefined {
  try {
    const state = progressState(fs, dir)
    if (state?.card !== card || state.workflow.name !== name) return undefined
    const text = fs.readFileSync(join(dir, FROZEN_WORKFLOW))
    if (hashOf(text) !== state.workflow.hash) return undefined
    const workflow = parseFrozenWorkflow(text, dir, state)
    if (workflow?.name !== name) return undefined
    const children = workflow.steps.some(
      step => step.each === 'cards' && step.id !== state.fanoutChild,
    )
      ? childProgressStates(fs, dir, state.workflow)
      : []
    return progress(workflow, state, children)
  } catch {
    // Progress is optional when a saved run cannot be read.
    return undefined
  }
}

/** The latest saved eligibility of the step a stage names. */
function savedEligibility(
  fs: FileSystemService,
  dir: string,
  { card, stage }: { card: string; stage: string | undefined },
) {
  try {
    const state = requireState({ files: fs, dir })
    if (state.card !== card) return undefined
    const records = state.eligibility?.boundaries ?? []
    return parseEligibility([...records].reverse().find(record => record.step === stage))
  } catch {
    // Like progress: optional when a saved run cannot be read.
    return undefined
  }
}

export function withRunProgress(
  sink: ConsoleSink,
  mode: OutputMode | undefined,
  fs: FileSystemService,
  locate: (card: string) => { dir: string; workflow: string } | undefined,
): ConsoleSink {
  if (mode !== 'json') return sink
  return {
    ...sink,
    event(event, iteration) {
      const { card } = event
      if (
        card === undefined ||
        event.progress !== undefined ||
        (event.event !== 'stage' && event.event !== 'card-end')
      )
        return sink.event(event, iteration)
      const run = locate(card)
      const snapshot =
        run === undefined ? undefined : savedProgress(fs, run.dir, card, run.workflow)
      const eligibility =
        run === undefined || event.event !== 'stage'
          ? undefined
          : savedEligibility(fs, run.dir, { card, stage: event.stage })
      sink.event(
        {
          ...event,
          ...(snapshot !== undefined && { progress: snapshot }),
          ...(eligibility !== undefined && { eligibility }),
        },
        iteration,
      )
    },
  }
}

export function blockedReviewTarget(saved: ReturnType<typeof savedWorkflow>) {
  if (!saved) return undefined
  const { state, workflow } = saved
  const index = workflow.steps.findIndex(step => !stepSettled(step, state.steps[step.id]?.state))
  const step = workflow.steps[index]
  if (step?.kind !== 'loop') return undefined
  const review = step.steps?.find(
    child => child.kind === 'review' && state.steps[`${step.id}/${child.id}`]?.state === 'blocked',
  )
  if (!review) return undefined
  const outputs = workflow.steps.slice(0, index).map(item => state.steps[item.id]?.outputs)
  const { pr, head }: { pr?: unknown; head?: unknown } = Object.assign(
    {},
    ...outputs,
    state.replay?.inputs,
    state.latest,
  )
  return typeof pr === 'number' && typeof head === 'string' && /^[a-f0-9]{40}$/.test(head)
    ? { pr, head }
    : undefined
}

export async function saveReviewHead(
  fs: FileSystemService,
  dir: string,
  state: RunStateFile,
  head: string,
) {
  await writeAtomic(
    fs,
    join(dir, STATE_FILE),
    JSON.stringify(
      {
        ...state,
        latest: { ...state.latest, head },
      },
      null,
      2,
    ),
  )
}
