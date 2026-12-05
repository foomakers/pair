import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import AdmZip from 'adm-zip'
import { expect, it } from 'vitest'
import { sessionFiles } from '../../src/cli/session-files'
import { start } from '../../src/engine'
import { adoptLegacyLedger, closeRun, measured, recordStep } from '../../src/telemetry'

const script = resolve(
  __dirname,
  '../../../knowledge-hub/dataset/.skills/capability/workflow/scripts/workflow.mjs',
)
const run = 'quick-42'
const row = {
  schema: 2,
  type: 'step',
  run,
  workflow: 'quick',
  card: '42',
  step: 'draft',
  status: 'ok',
  durationMs: 42,
  attempt: 1,
}
const ledger = `${JSON.stringify(row)}\n`
const workflow = {
  file: 'quick.yaml',
  text: 'version: 1\nname: quick\nsteps:\n  draft:\n    kind: implement\n',
}

const history = (root: string, mode: string, ...args: string[]) =>
  JSON.parse(
    execFileSync(process.execPath, [script, 'telemetry', mode, '--working', root, ...args], {
      encoding: 'utf8',
    }),
  )

it('#797 AC3–AC4 / PR798-01: re-imports a restarted legacy run under its original instance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-restart-'))
  const execution = { dir: join(root, 'runs', run), files: sessionFiles }
  const retained = { ...execution, telemetryRoot: join(root, 'telemetry') }
  try {
    await start(execution, workflow, { card: '42' })
    writeFileSync(join(execution.dir, 'telemetry.jsonl'), ledger)
    const first = history(root, 'import')
    expect(first).toMatchObject({ imported: 1, verified: 1 })

    await start(retained, workflow, { card: '42', restart: true })

    expect(history(root, 'import')).toMatchObject({
      imported: 0,
      verified: 1,
      sources: [{ ledger: first.sources[0].ledger, records: 1 }],
    })
    expect(history(root, 'read').instances).toHaveLength(1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('#797 AC2–AC4 / PR798-02: restarts without adopting the prior reconstructed ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-reconstructed-'))
  const execution = { dir: join(root, 'runs', run), files: sessionFiles }
  const retained = { ...execution, telemetryRoot: join(root, 'telemetry') }
  try {
    await start(execution, workflow, { card: '42' })
    writeFileSync(join(execution.dir, 'telemetry.jsonl'), ledger)
    const reconstructed = 'telemetry.reconstructed.jsonl'
    writeFileSync(join(execution.dir, reconstructed), ledger)

    await start(retained, workflow, { card: '42', restart: true })
    await adoptLegacyLedger(retained)
    await recordStep(retained, {
      step: { id: 'draft', kind: 'implement', uses: 'pair-process-implement', attempt: 1 },
      host: 'session',
      settings: { engine: 'codex' },
      startedAt: new Date(0),
      durationMs: 10,
      tokens: measured({ read: 1, cached: 0, written: 1 }),
      status: 'ok',
    })
    await closeRun(retained, 'done')

    expect(history(root, 'read').instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rows: [
            expect.objectContaining({ type: 'step', durationMs: 10 }),
            expect.objectContaining({ type: 'run', durationMs: 10, steps: 1 }),
          ],
        }),
      ]),
    )
    const [archived] = readdirSync(join(execution.dir, 'archive'))
    expect(readFileSync(join(execution.dir, 'archive', archived!, reconstructed), 'utf8')).toBe(
      ledger,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('#797 AC3: inventories a ZIP copy, distinct restart, live writer and unreadable ledger without writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-history-'))
  try {
    const write = (target: string, value: string) => {
      const path = join(root, target)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, value)
    }
    write(`runs/${run}/telemetry.jsonl`, ledger)
    write(`runs/${run}/archive/first/telemetry.reconstructed.jsonl`, ledger)
    write(`runs/${run}/run.lock`, '{}')
    write('runs/broken/telemetry.jsonl', 'not json\n')
    const zip = new AdmZip()
    zip.addFile(`backup/runs/${run}/archive/first/telemetry.jsonl`, Buffer.from(ledger))
    const archive = join(root, 'backup.zip')
    zip.writeZip(archive)
    const output = execFileSync(
      process.execPath,
      [script, 'telemetry', 'inventory', '--working', root, '--source', archive],
      { encoding: 'utf8' },
    )
    expect(JSON.parse(output)).toMatchObject({
      instances: 2,
      sources: expect.arrayContaining([
        expect.objectContaining({ status: 'live', records: 1 }),
        expect.objectContaining({ status: 'ready', records: 1 }),
        expect.objectContaining({ status: 'duplicate', records: 1 }),
        expect.objectContaining({ status: 'unreadable' }),
      ]),
    })
    expect(existsSync(join(root, 'telemetry'))).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('#797 AC3 and AC6: publishes raw history, repairs missing lineage, and verifies bytes and counts', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-import-'))
  try {
    const source = join(root, 'runs', run, 'telemetry.jsonl')
    mkdirSync(dirname(source), { recursive: true })
    const closing = { ...row, type: 'run', status: 'parked' }
    const raw = ` ${ledger}\r\n${JSON.stringify(closing)}\r\n${JSON.stringify({ ...closing, status: 'done' })}`
    writeFileSync(source, raw)
    const retained = join(root, 'telemetry')
    mkdirSync(retained)
    writeFileSync(join(retained, 'records.jsonl'), 'existing standalone data')
    expect(history(root, 'import')).toMatchObject({ imported: 1, verified: 1, skipped: 0 })
    const file = readdirSync(retained).find(name => name.startsWith(`${run}--`))!
    expect(readFileSync(join(retained, file), 'utf8')).toBe(raw)
    expect(history(root, 'verify')).toMatchObject({
      verified: 1,
      sources: [{ status: 'verified', records: 3, bytes: Buffer.byteLength(raw) }],
    })
    rmSync(join(retained, 'lineage'), { recursive: true })
    expect(history(root, 'verify')).toMatchObject({ verified: 0, skipped: 1 })
    expect(history(root, 'import')).toMatchObject({ imported: 0, verified: 1, skipped: 0 })
    expect(history(root, 'import')).toMatchObject({ imported: 0, verified: 1, skipped: 0 })
    expect(readFileSync(join(retained, 'records.jsonl'), 'utf8')).toBe('existing standalone data')
    writeFileSync(join(retained, file), 'different data')
    expect(history(root, 'import')).toMatchObject({ imported: 0, verified: 0, skipped: 1 })
    expect(readFileSync(join(retained, file), 'utf8')).toBe('different data')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
