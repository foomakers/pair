import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryFiles } from '../engine/memory-files'
import { factoryLineKey, readFactoryStarts, recordFactoryStart } from './start-record'
import * as records from './start-record'

const line = { workingArea: '/working', file: '/project/demo.yaml', line: 'nightly' }

afterEach(() => vi.useRealTimers())

describe('factory record reader (#927 AC6)', () => {
  it('reads a scheduled start before and after it finishes', async () => {
    const files = createMemoryFiles()
    const startedAt = '2026-12-30T08:00:00.000Z'
    const endedAt = '2026-12-30T08:01:00.000Z'
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(startedAt))
    const finish = await recordFactoryStart(files, line, 'scheduled')
    expect(readFactoryStarts(files, line)).toEqual([
      { startedAt, trigger: 'scheduled', cardIds: [] },
    ])

    vi.setSystemTime(new Date(endedAt))
    await finish('ok', ['42'])
    expect(readFactoryStarts(files, line)).toEqual([
      { startedAt, trigger: 'scheduled', cardIds: ['42'], endedAt, result: 'ok' },
    ])
  })

  it('refuses valid JSON with an incomplete completion record and names the file', () => {
    const path = join(line.workingArea, 'automation', 'factory', `${factoryLineKey(line)}.json`)
    const files = createMemoryFiles({
      [path]: JSON.stringify({
        starts: [
          { startedAt: '2026-12-30T08:00:00.000Z', trigger: 'manual', cardIds: [], result: 'ok' },
        ],
      }),
    })
    expect(() => readFactoryStarts(files, line)).toThrow(path)
  })
})

describe('factory skip records (#928 AC2)', () => {
  it('preserves a later skip when an already running start finishes', async () => {
    const files = createMemoryFiles()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T08:00:00.000Z'))
    const finish = await recordFactoryStart(files, line, 'scheduled')
    const at = '2026-12-30T08:01:00.000Z'
    await records.recordFactorySkip(files, line, { at, reason: 'already running' })
    await finish('ok', ['42'])

    expect(records.readFactoryRecord(files, line)).toMatchObject({
      lastSkip: { at, reason: 'already running' },
      starts: [{ trigger: 'scheduled', result: 'ok', cardIds: ['42'] }],
    })
  })
})
