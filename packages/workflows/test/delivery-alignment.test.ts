import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runGate } from '../src/checks'
import { next, record, start } from '../src/engine'
import { createMemoryFiles } from '../src/engine/memory-files'
import { validate } from '../src/validate'

// #752 AC1, AC2, AC4–AC7: exercise the published definitions, not a hand-written route.
const root = resolve(__dirname, '../../knowledge-hub/dataset/.pair')
const sources = [
  'adoption/tech/workflows/delivery.yaml',
  'knowledge/guidelines/collaboration/automation/workflow-examples/delivery.yaml',
]
const H = 'a'.repeat(40)
const H2 = 'b'.repeat(40)
const validation = {
  skillExists: () => true,
  gateKeys: ['target:pr'],
  launchInputs: ['card'],
  isSafeText: () => true,
}

describe.each(sources)('delivery alignment: %s (#752)', path => {
  const text = readFileSync(resolve(root, path), 'utf8')
  const source = { file: 'delivery.yaml', text }
  const workflow = () => {
    const result = validate(text, source.file, validation)
    expect(result.errors).toEqual([])
    return result.workflow!
  }

  async function atGate() {
    const run = { dir: '/runs/delivery-752', files: createMemoryFiles() }
    await start(run, source, { card: '752' })
    const implement = (await next(run)).ready[0]!
    expect(implement.kind).toBe('implement')
    await record(run, implement.id, {
      status: 'ok',
      summary: 'opened',
      pr: 12,
      branch: 'feature/US-752-x',
      head: H,
    })
    const review = (await next(run)).ready[0]!
    expect(review.kind).toBe('review')
    await record(run, review.id, {
      status: 'ok',
      summary: 'approved',
      verdict: 'approved',
      reviewedHead: H,
      findings: [],
    })
    const gate = (await next(run)).ready[0]!
    expect(gate.kind).toBe('gate')
    return { run, gate }
  }

  async function decide(
    run: Awaited<ReturnType<typeof atGate>>['run'],
    gate: Awaited<ReturnType<typeof atGate>>['gate'],
    required: boolean,
    head = H,
  ) {
    const result = await runGate(
      { checks: gate.with!.checks as ('head-unchanged' | 'ci-green' | 'base-current')[] },
      {
        registry: {},
        run: async () => ({ code: 0, output: '' }),
        facts: {
          ci: async () => 'green',
          head: async () => head,
          reviewedHead: async () => H,
          reviewApproved: async () => true,
          openPrerequisites: async () => [],
          baseUpdate: async () => (required ? 'required' : 'current'),
        },
      },
    )
    await record(run, gate.id, result)
    return next(run)
  }

  it('declares a finite alignment return and separate finite fix allowance', () => {
    const steps = workflow().steps
    const loop = steps.find(step => step.kind === 'loop')
    const align = steps.find(
      step => step.kind === 'generic' && step.skill === 'pair-capability-align-pr',
    )
    const gate = steps.find(step => step.kind === 'gate')
    expect(loop?.max).toBeGreaterThan(0)
    expect(gate?.with?.checks).toContain('base-current')
    expect(align?.return?.max).toBeGreaterThan(0)
    expect(align?.return?.unchanged).toBe(gate?.id)
  })

  it('revalidates the published head before approval', async () => {
    const { run, gate } = await atGate()
    const alignment = (await decide(run, gate, true)).ready[0]!
    expect(alignment.kind).toBe('generic')
    await record(run, alignment.id, {
      status: 'ok',
      summary: 'published',
      result: 'updated',
      handoff: JSON.stringify({ oldHead: H, newHead: H2, baseSha: 'c'.repeat(40) }),
    })
    const review = (await next(run)).ready[0]!
    expect(review.kind).toBe('review')
    expect(review.inputs.head).toBe(H2)
    await record(run, review.id, {
      status: 'ok',
      summary: 'approved',
      verdict: 'approved',
      reviewedHead: H2,
      findings: [],
    })
    const freshGate = (await next(run)).ready[0]!
    expect(freshGate.kind).toBe('gate')
    expect(freshGate.inputs.reviewedHead).toBe(H2)
  })

  it('rechecks unchanged without review and stops when the requirement persists', async () => {
    const { run, gate } = await atGate()
    const alignment = (await decide(run, gate, true)).ready[0]!
    expect(alignment.kind).toBe('generic')
    await record(run, alignment.id, {
      status: 'ok',
      summary: 'unchanged',
      result: 'unchanged',
      head: H,
    })
    const recheck = (await next(run)).ready[0]!
    expect(recheck.kind).toBe('gate')
    const stopped = await decide(run, recheck, true)
    expect(stopped.ready).toEqual([])
    expect(stopped.run).not.toBe('running')
  })

  it.each(['conflict', 'error'])('stops before approval on %s', async result => {
    const { run, gate } = await atGate()
    const alignment = (await decide(run, gate, true)).ready[0]!
    expect(alignment.kind).toBe('generic')
    await record(run, alignment.id, { status: 'failed', summary: result, result })
    const stopped = await next(run)
    expect(stopped.ready).toEqual([])
    expect(stopped.run).not.toBe('running')
  })
})
