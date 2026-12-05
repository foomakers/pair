import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { sessionFiles } from '../../src/cli/session-files'
import { start } from '../../src/engine'
import { closeRun, reopenRun } from '../../src/telemetry'

const capabilities = resolve(__dirname, '../../../knowledge-hub/dataset/.skills/capability')
const analyzer = join(capabilities, 'analyze-workflow-runs/scripts/analyze.mjs')
const workflow = join(capabilities, 'workflow/scripts/workflow.mjs')

const invoke = (file: string, ...args: string[]) =>
  JSON.parse(execFileSync(process.execPath, [file, ...args], { encoding: 'utf8' }))

it('#797 AC4 / PR798-03: reports a retained closing as historical after a resume without telemetry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-reopen-'))
  const run = {
    dir: join(root, 'runs/quick-42'),
    files: sessionFiles,
    telemetryRoot: join(root, 'telemetry'),
  }
  const source = {
    file: 'quick.yaml',
    text: 'version: 1\nname: quick\nsteps:\n  draft:\n    kind: implement\n',
  }
  const analyze = () => invoke(analyzer, 'passes', '--working', root).runs
  try {
    await start(run, source, { card: '42' })
    await reopenRun(run)
    expect(analyze()).toEqual([])
    await closeRun(run, 'parked')
    const [file] = readdirSync(run.telemetryRoot)
    const ledger = join(run.telemetryRoot, file!)
    const parked = readFileSync(ledger, 'utf8')
    expect(analyze()).toMatchObject([{ status: 'parked', closings: ['parked'] }])

    expect(await start(run, source, { card: '42' })).toMatchObject({ status: 'resumed' })
    await reopenRun(run)
    expect(analyze()).toMatchObject([{ status: 'open', closings: ['parked'], executions: 0 }])
    const reopened = readFileSync(ledger, 'utf8')
    expect(reopened.startsWith(parked)).toBe(true)
    await reopenRun(run)
    expect(readFileSync(ledger, 'utf8')).toBe(reopened)

    await closeRun(run, 'done')
    rmSync(run.dir, { recursive: true })
    expect(analyze()).toMatchObject([
      { status: 'done', closings: ['parked', 'done'], executions: 0 },
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('#797 AC4: counts overlapping sources once and preserves restart and usage evidence after cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-analysis-'))
  const runs = join(root, 'runs')
  try {
    const write = (target: string, body: unknown) => {
      const path = join(root, target)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify(body)}\n`)
    }
    const step = {
      schema: 2,
      type: 'step',
      run: 'quick-42',
      workflow: 'quick',
      card: '42',
      step: 'draft',
      kind: 'generic',
      durationMs: 42,
      attempt: 1,
    }
    const historical = { ...step, status: 'needs-human', reconstructed: true }
    write('runs/quick-42/telemetry.jsonl', historical)
    write('runs/quick-42/archive/first/telemetry.jsonl', historical)
    const legacy = invoke(analyzer, 'passes', '--runs', runs, '--card', '42').runs
    expect(legacy).toHaveLength(2)
    expect(legacy[0].steps[0].statuses).toEqual(['needs-decision'])
    write('telemetry/quick-42--fresh.jsonl', {
      ...step,
      status: 'ok',
      tokens: {
        read: { source: 'measured', value: 12 },
        cached: { source: 'unknown', value: null },
        written: { source: 'estimated', value: 8 },
      },
    })
    const imported = invoke(workflow, 'telemetry', 'import', '--working', root)
    expect(imported).toMatchObject({
      verified: 2,
      skipped: 0,
    })
    const retained = join(root, 'telemetry')
    const origin = imported.sources[0].ledger as string
    const alias = 'quick-42--secondary-copy.jsonl'
    const lineage = (name: string) =>
      join(retained, 'lineage', `${createHash('sha256').update(name).digest('hex')}.json`)
    writeFileSync(join(retained, alias), readFileSync(join(retained, origin)))
    const evidence = JSON.parse(readFileSync(lineage(origin), 'utf8'))
    writeFileSync(lineage(alias), JSON.stringify({ ...evidence, ledger: alias }))
    const before = invoke(analyzer, 'cost', '--working', root, '--run', 'quick-42')
    expect(before.runs).toHaveLength(3)
    expect(new Set(before.runs.map((one: { instance: string }) => one.instance)).size).toBe(3)
    expect(before.runs.filter((one: { reconstructed: boolean }) => one.reconstructed)).toHaveLength(
      2,
    )
    expect(
      before.runs.find((one: { instance: string }) => one.instance === 'fresh').total.tokens,
    ).toMatchObject({
      read: { source: 'measured', value: 12 },
      cached: { source: 'unknown', value: null },
      written: { source: 'estimated', value: 8 },
    })
    expect(
      before.runs.find((one: { reconstructed: boolean }) => one.reconstructed).total.tokens.read,
    ).toMatchObject({ source: 'unknown', value: null })
    rmSync(runs, { recursive: true })
    expect(invoke(analyzer, 'cost', '--working', root, '--run', 'quick-42')).toEqual(before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('#797 AC8: retains free-theme telemetry by workflow without attributing it to a card', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-brainstorm-telemetry-'))
  const run = (...args: string[]) =>
    invoke(
      workflow,
      'telemetry',
      'brainstorm',
      '--working',
      root,
      '--theme',
      'Telemetry Retention',
      ...args,
    )
  try {
    expect(run('start')).toEqual({ enabled: false })
    expect(invoke(analyzer, 'passes', '--working', root).runs).toEqual([])
    const first = run('start', '--telemetry')
    expect(first).toMatchObject({ enabled: true, run: 'brainstorm-telemetry-retention' })
    expect(run('record', '--telemetry', '--status', 'needs-decision')).toMatchObject({
      ledger: first.ledger,
    })
    expect(run('start', '--telemetry')).toMatchObject({ ledger: first.ledger })
    run('record', '--telemetry', '--status', 'ok')
    const restarted = run('start', '--telemetry', '--restart')
    expect(restarted.ledger).not.toBe(first.ledger)
    run('record', '--telemetry', '--status', 'ok')
    const analyzed = invoke(analyzer, 'passes', '--working', root, '--workflow', 'brainstorm').runs
    expect(analyzed).toHaveLength(2)
    const resumed = analyzed.find((one: { instance: string }) => one.instance === first.instance)
    expect(resumed).not.toHaveProperty('card')
    expect(resumed).toMatchObject({
      telemetryDirectory: 'brainstorming',
      closings: ['parked', 'done'],
      executions: 2,
    })
    expect(invoke(analyzer, 'passes', '--working', root, '--card', '42').runs).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 15_000)
