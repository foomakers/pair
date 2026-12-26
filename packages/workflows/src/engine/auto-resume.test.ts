import {
  AUTO_RESUME_RETRIES,
  CREDITS_COOL_OFF_MS,
  autoResume,
  chargeAutoResume,
  DEFAULT_BACKOFF,
  frozenWorkflow,
  scheduleAutoResume,
  start,
  unfinishedRun,
  type RunDirectory,
} from '.'
import { createMemoryFiles } from './memory-files'

const SOURCE = {
  text: 'version: 1\nname: quick\nsteps:\n  implement:\n    kind: implement\n  review:\n    kind: review\n',
  file: 'workflows/quick.yaml',
}
const DIR = '/main/.pair/working/runs/quick-1'
const NOW = 10 * CREDITS_COOL_OFF_MS

async function runWith(implement: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const run: RunDirectory = { files: createMemoryFiles(), dir: DIR }
  await start(run, SOURCE, { card: '1' })
  const state = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
  const next = { ...state, ...extra, steps: { ...state.steps, implement } }
  await run.files.writeFile(`${DIR}/state.json`, JSON.stringify(next))
  return { run, workflow: frozenWorkflow(run), state: next }
}

// #830 AC4-AC7: policy by stop reason, in the engine.
it.each([
  ['crash-orphaned running step', { state: 'running' }, 'resume'],
  ['host timeout', { state: 'failed', detail: 'host command timed out after 30000ms' }, 'resume'],
  ['fact-unreadable', { state: 'failed', reason: 'fact-unreadable' }, 'resume'],
  ['card-not-found', { state: 'failed', reason: 'card-not-found' }, 'resume'],
  ['result-not-confirmed', { state: 'failed', reason: 'result-not-confirmed' }, 'resume'],
  ['invalid-result', { state: 'failed', reason: 'invalid-result' }, 'resume'],
  ['no-result', { state: 'failed', reason: 'no-result' }, 'resume'],
  ['needs-decision', { state: 'needs-decision', reason: 'needs-decision' }, 'stay'],
  ['blocked', { state: 'blocked', reason: 'blocked' }, 'stay'],
  ['gate-failed', { state: 'failed', reason: 'gate-failed' }, 'stay'],
])('#830 %s -> %s', async (_name, implement, verdict) => {
  const { workflow, state } = await runWith(implement)
  expect(autoResume(workflow, state, { stoppedAt: NOW, now: NOW })).toBe(verdict)
})

it('#830 AC7 a stopped approval is resumed only to re-read its answers', async () => {
  const run: RunDirectory = { files: createMemoryFiles(), dir: DIR }
  await start(
    run,
    {
      text: 'version: 1\nname: quick\nsteps:\n  approval:\n    kind: approval\n',
      file: 'quick.yaml',
    },
    { card: '1' },
  )
  const state = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
  const stopped = { ...state, steps: { approval: { state: 'needs-decision' } } }
  expect(autoResume(frozenWorkflow(run), stopped, { stoppedAt: NOW, now: NOW })).toBe('resume')
})

it('#830 AC6 credits stay parked until the cool-off elapses', async () => {
  const { workflow, state } = await runWith({ state: 'failed', reason: 'engine-credits-exhausted' })
  expect(autoResume(workflow, state, { stoppedAt: NOW, now: NOW + CREDITS_COOL_OFF_MS - 1 })).toBe(
    'cool-off',
  )
  expect(autoResume(workflow, state, { stoppedAt: NOW, now: NOW + CREDITS_COOL_OFF_MS })).toBe(
    'resume',
  )
})

it('#830 AC8 the retry budget persists in state.json and parks with the original reason', async () => {
  const { run, workflow, state } = await runWith({ state: 'failed', reason: 'no-result' })
  let current = state
  for (let i = 0; i < AUTO_RESUME_RETRIES; i++) {
    expect(autoResume(workflow, current, { stoppedAt: NOW, now: NOW })).toBe('resume')
    await chargeAutoResume(run, workflow, current)
    current = JSON.parse(run.files.readFileSync(`${DIR}/state.json`))
  }
  expect(current.autoResumes).toEqual({ implement: AUTO_RESUME_RETRIES })
  expect(autoResume(workflow, current, { stoppedAt: NOW, now: NOW })).toBe('stay')
  expect(current.steps.implement.reason).toBe('no-result')
})

it('#830 unfinishedRun ignores another card or workflow', async () => {
  const { run } = await runWith({ state: 'failed', reason: 'no-result' })
  expect(unfinishedRun(run, { card: '1', workflow: 'quick' })).toBeDefined()
  expect(unfinishedRun(run, { card: '2', workflow: 'quick' })).toBeUndefined()
  expect(unfinishedRun(run, { card: '1', workflow: 'other' })).toBeUndefined()
})

const POLICY = { policy: DEFAULT_BACKOFF, random: () => 0 }
const saved = (run: RunDirectory) => JSON.parse(run.files.readFileSync(`${DIR}/state.json`))

it('#918 AC1/AC2/AC5 the automatic resume saves a growing time once, and keeps it', async () => {
  const { run, workflow } = await runWith(
    { state: 'failed', reason: 'no-result', executions: 2 },
    { autoResumes: { implement: 1 } },
  )
  expect(await scheduleAutoResume(run, workflow, { ...POLICY, stoppedAt: NOW })).toBe(NOW + 10_000)
  expect(saved(run).steps.implement.waitingForRetry).toEqual({
    attempt: 3,
    at: new Date(NOW + 10_000).toISOString(),
  })
  expect(await scheduleAutoResume(run, workflow, { ...POLICY, stoppedAt: NOW + 60_000 })).toBe(
    NOW + 10_000,
  )
  expect(saved(run).autoResumes).toEqual({ implement: 1 })
  await chargeAutoResume(run, workflow, saved(run))
  expect(saved(run).autoResumes).toEqual({ implement: 2 })
  expect(saved(run).steps.implement.waitingForRetry).toBeUndefined()
})

it('#918 AC6 exhausted credits get the cool-off only', async () => {
  const { run, workflow } = await runWith({ state: 'failed', reason: 'engine-credits-exhausted' })
  expect(await scheduleAutoResume(run, workflow, { ...POLICY, stoppedAt: NOW })).toBeUndefined()
})

it.each([
  ['Retry-After: 30', 'resume'],
  ['Retry-After: 900', 'stay'],
])('#918 AC8 a crash with %s -> %s', async (hint, verdict) => {
  const { workflow, state } = await runWith({
    state: 'failed',
    reason: 'crash',
    executions: 1,
    attempts: [{ attempt: 1, kind: 'crash', detail: 'engine exited', stderrTail: [hint] }],
  })
  expect(autoResume(workflow, state, { stoppedAt: NOW, now: NOW })).toBe(verdict)
})

it('#918 AC3 918-R1-2: stderr wording does not make a crash resumable', async () => {
  const { workflow, state } = await runWith({
    state: 'failed',
    reason: 'crash',
    executions: 1,
    attempts: [
      { attempt: 1, kind: 'crash', detail: 'engine exited', stderrTail: ['request timeout'] },
    ],
  })
  expect(autoResume(workflow, state, { stoppedAt: NOW, now: NOW })).toBe('stay')
})
