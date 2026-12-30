import { InMemoryFileSystemService } from '@pair/content-ops'
import { expect, it } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import { readLedgerTail } from './ledger'

// #885 T-3 AC3: a saved byte offset must exclude any unfinished line.
it('resumes at a byte offset when an append splits a UTF-8 character', async () => {
  const fs = new InMemoryFileSystemService({}, '/repo', '/repo')
  const { pairrun: run, pairinstance, data } = FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']
  const file = `/repo/telemetry/${run}--${pairinstance}.jsonl`
  const first = { ...data, run, explain: 'Terminée' }
  const second = { ...data, run, durationMs: 500, explain: 'Validé' }
  const completed = Buffer.from(`${JSON.stringify(first)}\n`)
  const split = Buffer.from(`${JSON.stringify(second)}\n`)
  const middleOfCharacter = split.indexOf('é') + 1

  await fs.writeFileBinary(file, Buffer.concat([completed, split.subarray(0, middleOfCharacter)]))
  const initial = await readLedgerTail(fs, file, run, 0)
  expect(initial).toEqual({ offset: completed.length, rows: [first] })

  await fs.writeFileBinary(file, Buffer.concat([completed, split]))
  const resumed = await readLedgerTail(fs, file, run, initial!.offset)
  expect(resumed).toEqual({ offset: completed.length + split.length, rows: [second] })
  expect(await readLedgerTail(fs, file, run, resumed!.offset)).toBeUndefined()
})
