import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import AdmZip from 'adm-zip'
import { expect, it } from 'vitest'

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

it('#797 AC3: inventories a ZIP copy, distinct restart, live writer and unreadable ledger without writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'pair-telemetry-history-'))
  try {
    const write = (target: string, value: string) => {
      const path = join(root, target)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, value)
    }
    write(`runs/${run}/telemetry.jsonl`, ledger)
    write(`runs/${run}/archive/first/telemetry.jsonl`, ledger)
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
