import { next, record, start, type RunDirectory } from '.'
import { stepInputFailure } from '../host/execute'
import { createMemoryFiles } from './memory-files'
import { describe, expect, it } from 'vitest'

const WORKFLOW = `version: 1
name: wf
steps:
  scan:
    kind: generic
    skill: my-skill
    outputs:
      severity: [low, high]
      meta:
        type: object
        properties:
          count: { type: integer }
          tag: { type: string }
  act:
    kind: generic
    skill: my-skill
    inputs:
      scan.severity: string
      scan.meta.count: integer
`
const SOURCE = { text: WORKFLOW, file: 'workflows/wf.yaml' }
const open = (): RunDirectory => ({
  files: createMemoryFiles(),
  dir: '/main/.pair/working/runs/wf-1',
})
const OK = { status: 'ok', summary: 'scanned' }

const launchAfter = async (result: Record<string, unknown>) => {
  const run = open()
  await start(run, SOURCE, { card: '1' })
  await next(run)
  const recorded = await record(run, 'scan', { ...OK, ...result })
  return { recorded, ready: (await next(run)).ready[0] }
}

describe('#837 step results and inputs at run time (AC-3, AC-5, AC-6)', () => {
  it('stores every declared field and binds the inputs that name them', async () => {
    const { recorded, ready } = await launchAfter({ severity: 'high', meta: { count: 3 } })
    expect(recorded.status).toBe('ok')
    expect(ready).toMatchObject({
      id: 'act',
      inputs: { 'scan.severity': 'high', 'scan.meta.count': 3 },
    })
    expect(stepInputFailure(ready!)).toBeUndefined()
  })

  it.each([
    ['a missing field', { meta: {} }, 'severity'],
    ['a value outside the enum', { severity: 'urgent' }, 'severity: unknown value "urgent"'],
    ['a wrong type', { severity: 'low', meta: { count: 'x' } }, 'meta.count: expected integer'],
  ])('records %s as failed invalid-result and stores nothing', async (_name, result, detail) => {
    const { recorded, ready } = await launchAfter(result)
    expect(recorded).toMatchObject({
      status: 'failed',
      reason: 'invalid-result',
      detail: expect.stringContaining(detail),
    })
    expect(ready).toBeUndefined()
  })

  it('leaves an absent value missing, and fails a required one before launch', async () => {
    const { ready } = await launchAfter({ severity: 'low', meta: {} })
    expect(ready?.inputs).toEqual(
      expect.not.objectContaining({ 'scan.meta.count': expect.anything() }),
    )
    expect(stepInputFailure(ready!)).toMatchObject({
      status: 'failed',
      reason: 'invalid-input',
      detail: expect.stringContaining("missing key 'scan.meta.count'"),
    })
  })
})
