import {
  adoptLegacyLedger,
  closeRun,
  estimated,
  measured,
  recordStep,
  reopenRun,
  TELEMETRY_FILE,
  tokenTotal,
  type StepExecution,
  type Tokens,
} from '.'
import { requireState, start, type RunDirectory } from '../engine'
import { writeState } from '../engine/store'
import { createMemoryFiles } from '../engine/memory-files'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'quick.yaml' }
const DIR = '/main/.pair/working/runs/quick-627'
const FILE = `${DIR}/${TELEMETRY_FILE}`

async function open(): Promise<RunDirectory> {
  const run = { files: createMemoryFiles(), dir: DIR }
  await start(run, SOURCE, { card: '627' })
  return run
}

const recordsOf = (run: RunDirectory): unknown[] =>
  run.files
    .readFileSync(FILE)
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as unknown)

const IMPLEMENT: StepExecution = {
  step: { id: 'implement', kind: 'implement', uses: 'pair-process-implement', attempt: 1 },
  host: 'pair-run',
  settings: { engine: 'claude', model: 'claude-fable-5-2', effort: 'high' },
  startedAt: new Date('2026-11-21T10:00:00.000Z'),
  durationMs: 90_000,
  tokens: measured({ read: 100, cached: 1000, written: 10 }),
  status: 'ok',
}
const REVIEW: StepExecution = {
  ...IMPLEMENT,
  step: { id: 'review', kind: 'review', uses: 'pair-process-review', attempt: 1 },
  durationMs: 30_000,
  tokens: measured({ read: 20, cached: 200, written: 2 }),
}
const IDENTITY = { run: 'quick-627', workflow: 'quick', card: '627' }

describe('#921 AC7 token budget', () => {
  it('counts measured read, cached and written tokens', () => {
    expect(tokenTotal(IMPLEMENT.tokens)).toMatchObject({ value: 1110, source: 'measured' })
  })

  it('counts text estimates and names the missing component', () => {
    expect(tokenTotal(estimated('12345', 'abc'))).toMatchObject({
      value: 3,
      source: 'estimated',
      unknown: ['cached'],
    })
  })

  it('keeps fully unknown usage distinct from zero', () => {
    const unknown = { value: null, source: 'unknown' } as const
    expect(tokenTotal({ read: unknown, cached: unknown, written: unknown })).toMatchObject({
      value: null,
      source: 'unknown',
      unknown: ['read', 'cached', 'written'],
    })
  })
})

it('#797 AC2–AC3: resumes a legacy run with a single suffixed telemetry ledger', async () => {
  const legacy = await open()
  await recordStep(legacy, IMPLEMENT)
  const original = legacy.files.readFileSync(FILE)
  await legacy.files.rename(FILE, `${DIR}/telemetry.reconstructed.jsonl`)
  const files = {
    ...legacy.files,
    readdirSync: () => [{ name: 'telemetry.reconstructed.jsonl', isFile: () => true }],
  }
  const run = { files, dir: DIR, telemetryRoot: '/custom/telemetry' }
  await start(run, SOURCE, { card: '627' })
  await adoptLegacyLedger(run)
  await recordStep(run, REVIEW)
  const path = `/custom/telemetry/quick-627--${String(requireState(run).instanceId)}.jsonl`
  const retained = run.files.readFileSync(path)
  expect(retained.startsWith(original)).toBe(true)
  expect(retained.trimEnd().split('\n')).toHaveLength(2)
})

it('#797 AC8: persists a configured directory across resume and chooses the new/default path on restart', async () => {
  const run = { files: createMemoryFiles(), dir: DIR, telemetryRoot: '/custom/telemetry' }
  const grouped = {
    ...SOURCE,
    text: QUICK.replace('name: quick', 'name: quick\ntelemetryDirectory: group'),
  }
  await start(run, grouped, { card: '627' })
  expect(run.files.existsSync('/custom/telemetry/group')).toBe(false)
  const path = `/custom/telemetry/group/quick-627--${String(requireState(run).instanceId)}.jsonl`
  await recordStep(run, IMPLEMENT)
  await start(run, SOURCE, { card: '627' })
  await closeRun(run, 'parked')
  expect(
    run.files
      .readFileSync(path)
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line).telemetryDirectory),
  ).toEqual(['group', 'group'])
  await start(run, SOURCE, { card: '627', restart: true })
  await recordStep(run, IMPLEMENT)
  const flat = `/custom/telemetry/quick-627--${String(requireState(run).instanceId)}.jsonl`
  expect(JSON.parse(run.files.readFileSync(flat))).not.toHaveProperty('telemetryDirectory')
})

it.each(['..', 'nested/child', 'nested\\child', '/absolute', '', 'newline\n'])(
  '#797 AC8: rejects an invalid telemetryDirectory %j',
  async directory => {
    const invalid = {
      ...SOURCE,
      text: QUICK.replace(
        'name: quick',
        `name: quick\ntelemetryDirectory: ${JSON.stringify(directory)}`,
      ),
    }
    await expect(
      start({ files: createMemoryFiles(), dir: DIR }, invalid, { card: '627' }),
    ).rejects.toThrow('workflow-invalid')
  },
)

it('#797 AC1–AC2: retains every closing across resume and separates restarts', async () => {
  const run = { files: createMemoryFiles(), dir: DIR, telemetryRoot: '/custom/telemetry' }
  await start(run, SOURCE, { card: '627' })
  const first = requireState(run).instanceId
  expect(first).toMatch(/^[a-f0-9-]{36}$/)
  const ledger = `${run.telemetryRoot}/quick-627--${String(first)}.jsonl`
  expect(run.files.existsSync(ledger)).toBe(false)
  await recordStep(run, IMPLEMENT)
  await closeRun(run, 'failed')
  await start(run, SOURCE, { card: '627' })
  expect(requireState(run).instanceId).toBe(first)
  await recordStep(run, REVIEW)
  await closeRun(run, 'done')
  const lines = run.files.readFileSync(ledger).trimEnd().split('\n')
  expect(lines.map(line => JSON.parse(line).status)).toEqual(['ok', 'failed', 'ok', 'done'])
  await start(run, SOURCE, { card: '627', restart: true })
  const second = requireState(run).instanceId
  expect(second).not.toBe(first)
  await closeRun(run, 'done')
  expect(run.files.existsSync(`${run.telemetryRoot}/quick-627--${String(second)}.jsonl`)).toBe(true)
  expect(run.files.readFileSync(ledger).trimEnd().split('\n')).toEqual(lines)
  expect(run.files.existsSync(FILE)).toBe(false)
})

it('#797 AC2: upgrades old state once before retained writes', async () => {
  const run = { ...(await open()), telemetryRoot: '/custom/telemetry' }
  const { instanceId, ...legacy } = requireState(run)
  await writeState(run, legacy)
  await start(run, SOURCE, { card: '627' })
  const upgraded = requireState(run).instanceId
  expect(upgraded).toMatch(/^[a-f0-9-]{36}$/)
  expect(upgraded).not.toBe(instanceId)
  await start(run, SOURCE, { card: '627' })
  expect(requireState(run).instanceId).toBe(upgraded)
})

describe('step record (US-697 AC-1, AC-3)', () => {
  it('appends one record with identity, kind, host, engine, model, times, tokens with their source, outcome and attempt', async () => {
    const run = await open()
    await recordStep(run, IMPLEMENT)
    expect(recordsOf(run)).toEqual([
      {
        type: 'step',
        schema: 2,
        ...IDENTITY,
        step: 'implement',
        kind: 'implement',
        uses: 'pair-process-implement',
        host: 'pair-run',
        engine: 'claude',
        model: 'claude-fable-5-2',
        effort: 'high',
        startedAt: '2026-11-21T10:00:00.000Z',
        durationMs: 90_000,
        tokens: {
          read: { value: 100, source: 'measured' },
          cached: { value: 1000, source: 'measured' },
          written: { value: 10, source: 'measured' },
        },
        status: 'ok',
        attempt: 1,
      },
    ])
  })

  it('writes one record per execution of a re-executed step, numbered, with the reason of a failure', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, status: 'failed', reason: 'quality-gate' })
    await recordStep(run, REVIEW)
    await recordStep(run, { ...IMPLEMENT, step: { ...IMPLEMENT.step, attempt: 2 } })
    expect(recordsOf(run)).toMatchObject([
      { step: 'implement', status: 'failed', reason: 'quality-gate', attempt: 1 },
      { step: 'review', attempt: 1 },
      { step: 'implement', status: 'ok', attempt: 2 },
    ])
  })

  it('numbers an execution as the run does, also when the earlier ones were not recorded (PR #714 Q4)', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, step: { ...IMPLEMENT.step, attempt: 3 } })
    expect(recordsOf(run)).toMatchObject([{ step: 'implement', attempt: 3 }])
  })

  it('#704 F1: persists only known-safe process diagnostic text (AC-4, ADR-033)', async () => {
    const run = await open()
    const diagnosis = {
      kind: 'crash' as const,
      detail: 'Authorization: Bearer synthetic-detail-secret',
      exitCode: 1,
      signal: null,
      elapsedMs: 42,
      stderrTail: [
        'Connection refused',
        'Authorization: Bearer synthetic-stderr-secret',
        'synthetic-unlabelled-secret',
      ],
    }
    await recordStep(run, { ...IMPLEMENT, status: 'blocked', reason: 'fault', diagnosis })

    expect(recordsOf(run)).toMatchObject([
      {
        diagnosis: {
          ...diagnosis,
          detail: '[redacted]',
          stderrTail: ['Connection refused', '[redacted]', '[redacted]'],
        },
      },
    ])
  })

  it('migrates a historical step status when reading telemetry to append a step (#728 AC-3)', async () => {
    const run = await open()
    const legacy = {
      ...IDENTITY,
      type: 'step',
      schema: 2,
      step: IMPLEMENT.step.id,
      kind: IMPLEMENT.step.kind,
      uses: IMPLEMENT.step.uses,
      attempt: IMPLEMENT.step.attempt,
      host: IMPLEMENT.host,
      ...IMPLEMENT.settings,
      startedAt: IMPLEMENT.startedAt.toISOString(),
      durationMs: IMPLEMENT.durationMs,
      tokens: IMPLEMENT.tokens,
      status: 'needs-human',
      reason: 'needs-human',
    }
    await run.files.writeFile(FILE, `${JSON.stringify(legacy)}\n`)

    await recordStep(run, { ...IMPLEMENT, step: { ...IMPLEMENT.step, attempt: 2 } })

    const records = recordsOf(run)
    expect(records).toHaveLength(2)
    expect(records[0]).toEqual({ ...legacy, status: 'needs-decision' })
    expect(records[1]).toMatchObject({ step: 'implement', attempt: 2, status: 'ok' })
  })

  it('leaves out the model and the effort a step launched without', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, settings: { engine: 'codex' } })
    const [record] = recordsOf(run)
    expect(record).toMatchObject({ engine: 'codex' })
    expect(record).not.toHaveProperty('model')
    expect(record).not.toHaveProperty('effort')
    expect(record).not.toHaveProperty('reason')
  })
})

describe('estimate from text (US-697 AC-4)', () => {
  it('estimates read and written as a quarter of the characters, rounded up, and leaves cached unknown', () => {
    expect(estimated('x'.repeat(400), 'y'.repeat(41))).toEqual({
      read: { value: 100, source: 'estimated' },
      cached: { value: null, source: 'unknown' },
      written: { value: 11, source: 'estimated' },
    })
  })

  it('marks a record with estimated tokens as a lower bound', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, tokens: estimated('sent', 'final') })
    expect(recordsOf(run)).toMatchObject([{ estimate: 'lower-bound-from-text' }])
  })
})

describe('closing record (US-697 AC-2)', () => {
  it('holds the outcome, the number of executions and totals that are the sums of the step records', async () => {
    const run = await open()
    await recordStep(run, IMPLEMENT)
    await recordStep(run, REVIEW)
    await closeRun(run, 'done')
    expect(recordsOf(run).at(-1)).toEqual({
      type: 'run',
      schema: 2,
      ...IDENTITY,
      status: 'done',
      durationMs: 120_000,
      tokens: {
        read: { value: 120, source: 'measured' },
        cached: { value: 1200, source: 'measured' },
        written: { value: 12, source: 'measured' },
      },
      steps: 2,
    })
  })

  it('sums mixed sources as an estimate and lists unknown entries instead of counting them as zero', async () => {
    const run = await open()
    const fromText: Tokens = {
      read: { value: 7, source: 'estimated' },
      cached: { value: null, source: 'unknown' },
      written: { value: null, source: 'unknown' },
    }
    const unknown = { value: null, source: 'unknown' } as const
    await recordStep(run, { ...IMPLEMENT, tokens: { ...IMPLEMENT.tokens, written: unknown } })
    await recordStep(run, { ...REVIEW, tokens: fromText })
    await closeRun(run, 'parked')
    expect(recordsOf(run).at(-1)).toMatchObject({
      status: 'parked',
      tokens: {
        read: { value: 107, source: 'estimated' },
        cached: { value: 1000, source: 'measured', unknown: ['review#1'] },
        written: { value: null, source: 'unknown', unknown: ['implement#1', 'review#1'] },
      },
    })
  })

  it('keeps one closing record, the last line, when a closed run moves again and closes again', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, status: 'failed', reason: 'quality-gate' })
    await closeRun(run, 'failed')
    await recordStep(run, { ...IMPLEMENT, step: { ...IMPLEMENT.step, attempt: 2 } })
    await closeRun(run, 'done')
    expect(recordsOf(run)).toMatchObject([
      { type: 'step', attempt: 1 },
      { type: 'step', attempt: 2 },
      { type: 'run', status: 'done', steps: 2, durationMs: 180_000 },
    ])
  })

  it('a failed run resumed without telemetry loses its closing record, and keeps its steps (#672 AC-10)', async () => {
    const run = await open()
    await recordStep(run, { ...IMPLEMENT, status: 'failed', reason: 'quality-gate' })
    await closeRun(run, 'failed')
    await reopenRun(run)
    expect(recordsOf(run)).toMatchObject([{ type: 'step', status: 'failed' }])
    await reopenRun({ ...run, dir: `${DIR}-none` })
  })

  it('retains approval parks and their causes across resume and completion (R763-05)', async () => {
    const run = await open()
    await recordStep(run, { ...REVIEW, status: 'needs-decision', reason: 'approval' })
    await closeRun(run, 'parked')
    await reopenRun(run)
    expect(recordsOf(run).at(-1)).toMatchObject({ type: 'run', status: 'parked', historical: true })
    await recordStep(run, { ...REVIEW, step: { ...REVIEW.step, attempt: 2 } })
    await closeRun(run, 'done')
    expect(recordsOf(run)).toMatchObject([
      { type: 'step', reason: 'approval' },
      { type: 'run', status: 'parked' },
      { type: 'step', attempt: 2 },
      { type: 'run', status: 'done' },
    ])
  })

  it('starts a restarted run on an empty file: the records of the archived run stay with it', async () => {
    const run = await open()
    await recordStep(run, IMPLEMENT)
    const now = new Date('2026-11-21T12:00:00.000Z')
    await start(run, SOURCE, { card: '627', restart: true, now })
    expect(run.files.existsSync(FILE)).toBe(false)
    expect(run.files.existsSync(`${DIR}/archive/2026-11-21T12-00-00-000Z/${TELEMETRY_FILE}`)).toBe(
      true,
    )
  })
})
