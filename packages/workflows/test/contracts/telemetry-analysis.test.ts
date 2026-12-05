import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const capabilities = resolve(__dirname, '../../../knowledge-hub/dataset/.skills/capability')
const analyzer = join(capabilities, 'analyze-workflow-runs/scripts/analyze.mjs')
const workflow = join(capabilities, 'workflow/scripts/workflow.mjs')

const invoke = (file: string, ...args: string[]) =>
  JSON.parse(execFileSync(process.execPath, [file, ...args], { encoding: 'utf8' }))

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
    expect(invoke(workflow, 'telemetry', 'import', '--working', root)).toMatchObject({
      verified: 2,
      skipped: 0,
    })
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
