import { describe, expect, it } from 'vitest'
import { runGate } from '../../src/checks'
import { next, record, start } from '../../src/engine'
import { createMemoryFiles } from '../../src/engine/memory-files'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { validate } from '../../src/validate'
import { expandedWorkflowSource } from '../../src/expand'
import { resolve as resolveTestDir } from 'node:path'

const TEST_DIR = resolveTestDir(__dirname, '..')

it('ships delivery and full with the approved expansion (#700 AC-1, AC-2, AC-6)', () => {
  const dir = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair/adoption/tech/workflows')
  const source = (name: string) => readFileSync(resolve(dir, `${name}.yaml`), 'utf8')
  const result = validate(source('full'), 'full.yaml', {
    skillExists: name => !['refinement', 'delivery', 'classify-risk'].includes(name),
    gateKeys: ['gate-pr', 'target:pr'],
    launchInputs: ['card'],
    isSafeText: () => true,
    resolveWorkflow: name => ({ file: `${name}.yaml`, text: source(name) }),
  })
  expect(source('delivery')).not.toContain('gates: [gate-pr]')
  expect(result.errors).toEqual([])
  expect(result.workflow?.steps.map(step => step.id)).toEqual([
    'refinement/refine',
    'refinement/classify/assess',
    'refinement/classify/publish',
    'refinement/tasks',
    'delivery/implement',
    'delivery/rounds',
    'delivery/final-classify',
    'delivery/final-classify/assess',
    'delivery/final-classify/publish',
    'delivery/final-review',
    'delivery/checks',
    'delivery/align',
    'delivery/approve',
    'delivery/merge',
  ])
})

it.each(['.pair', 'packages/knowledge-hub/dataset/.pair'])(
  'delivery-auto reviews and gates before merge without approval: %s (#931 AC5)',
  copy => {
    const dir = resolve(TEST_DIR, '../../..', copy, 'adoption/tech/workflows')
    const source = (name: string) => readFileSync(resolve(dir, `${name}.yaml`), 'utf8')
    const { workflow, errors } = validate(source('delivery-auto'), 'delivery-auto.yaml', {
      skillExists: name => name !== 'classify-risk',
      gateKeys: ['target:pr'],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name => ({ file: `${name}.yaml`, text: source(name) }),
    })
    expect(errors).toEqual([])
    const kinds = workflow!.steps.map(step => step.kind)
    expect(kinds).not.toContain('approval')
    expect(workflow!.steps.find(step => step.kind === 'loop')?.until).toBe('review')
    expect(kinds.indexOf('loop')).toBeLessThan(kinds.indexOf('gate'))
    expect(kinds.indexOf('gate')).toBeLessThan(kinds.indexOf('merge'))
    expect(workflow!.steps.find(step => step.kind === 'gate')?.with).toEqual({
      gates: ['target:pr'],
      checks: ['ci-green', 'head-unchanged', 'base-current'],
    })
  },
)

it.each([
  {
    name: 'pending to green',
    answers: ['pending', 'green'],
    head: 'a'.repeat(40),
    reason: undefined,
  },
  { name: 'failed CI', answers: ['red'], head: 'a'.repeat(40), reason: 'ci-red' },
  { name: 'timeout', answers: ['pending'], head: 'a'.repeat(40), reason: 'ci-timeout' },
  { name: 'changed head', answers: ['green'], head: 'b'.repeat(40), reason: 'head-changed' },
] as const)('delivery gate: $name (#700 AC-8)', async ({ answers, head, reason }) => {
  const { runGate } = await import('../../src/checks')
  const { stepFacts } = await import('../../src/cli/workflow-facts')
  const dir = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair/adoption/tech/workflows')
  const result = validate(readFileSync(resolve(dir, 'delivery.yaml'), 'utf8'), 'delivery.yaml', {
    skillExists: name => name !== 'classify-risk',
    gateKeys: ['target:pr'],
    launchInputs: ['card'],
    isSafeText: () => true,
    resolveWorkflow: name => ({
      file: `${name}.yaml`,
      text: readFileSync(resolve(dir, `${name}.yaml`), 'utf8'),
    }),
  })
  expect(result.workflow?.steps.map(step => step.id).slice(-4)).toEqual([
    'checks',
    'align',
    'approve',
    'merge',
  ])
  const gate = result.workflow?.steps.find(step => step.id === 'checks')
  expect(gate?.with?.checks).toEqual(['ci-green', 'head-unchanged', 'base-current'])
  const reviewedHead = 'a'.repeat(40)
  const requests: Array<{ action: string; data?: unknown }> = []
  let index = 0
  let time = 0
  const facts = stepFacts(
    async request => {
      requests.push(request)
      if (request.action === 'ci') return answers[index++] ?? answers[answers.length - 1]
      if (request.action === 'head') return head
      if (request.action === 'base-update') return 'current'
      throw new Error(`unexpected ${request.action}`)
    },
    {
      id: 'checks',
      kind: 'gate',
      uses: '',
      with: gate!.with!,
      inputs: { card: '700', reviewedHead },
      attempt: 1,
    },
  )
  const verdict = await runGate(
    {
      checks: gate!.with!.checks as ('ci-green' | 'head-unchanged' | 'base-current')[],
      'timeout-minutes': gate!.with!['timeout-minutes'] as number | undefined,
    },
    {
      registry: {},
      run: async () => ({ code: 0, output: '' }),
      facts,
      now: () => time,
      sleep: async ms => {
        time += ms
      },
      pollMs: 60_000,
    },
  )
  expect(verdict.status).toBe(reason === undefined ? 'ok' : 'failed')
  expect(verdict.reason).toBe(reason)
  expect(
    requests
      .filter(request => request.action === 'ci')
      .every(
        request => JSON.stringify(request.data) === JSON.stringify({ expectedHead: reviewedHead }),
      ),
  ).toBe(true)
  if (reason === 'ci-timeout') expect(time).toBe(30 * 60_000)
  if (reason === undefined) expect(index).toBe(2)
})

async function recordClassify(run: Parameters<typeof next>[0], id: string, head: string) {
  expect((await next(run)).ready[0]).toMatchObject({
    id: `${id}/assess`,
    inputs: { head },
  })
  await record(run, `${id}/assess`, {
    status: 'ok',
    summary: 'assessed',
    tier: 'risk:green',
    assessed: 'risk:green',
    kept: false,
    labelTarget: 'pr',
  })
  expect((await next(run)).ready[0]?.id).toBe(`${id}/publish`)
  await record(run, `${id}/publish`, {
    status: 'ok',
    summary: 'published',
    added: [],
    removed: [],
  })
}

it.each(['approved', 'changes-requested'] as const)(
  'reviews the last allowed fix before stopping or gating: %s (#700 AC-9)',
  async verdict => {
    const { start, next, record, findingCountsOf } = await import('../../src/engine')
    const { createMemoryFiles } = await import('../../src/engine/memory-files')
    const dir = '/main/.pair/working/runs/delivery-700'
    const run = { dir, files: createMemoryFiles() }
    const path = resolve(
      TEST_DIR,
      '../../knowledge-hub/dataset/.pair/adoption/tech/workflows/delivery.yaml',
    )
    const text = readFileSync(path, 'utf8')
    const head = 'a'.repeat(40)
    const fixedHead = 'b'.repeat(40)
    const findings = [{ id: 'a', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }]
    const delivery = { text, file: 'delivery.yaml' }
    const { workflow } = validate(text, delivery.file, {
      skillExists: name => name !== 'classify-risk',
      gateKeys: ['target:pr'],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name => ({
        file: `${name}.yaml`,
        text: readFileSync(resolve(path, '..', `${name}.yaml`), 'utf8'),
      }),
    })
    await start(run, expandedWorkflowSource(workflow!, delivery), { card: '700' })
    expect((await next(run)).ready[0]?.id).toBe('implement')
    await record(run, 'implement', {
      status: 'ok',
      summary: 'opened',
      branch: 'feature/US-700-x',
      pr: 12,
      head,
    })
    for (let round = 0; round < 3; round++) {
      await recordClassify(run, 'rounds/classify', round ? fixedHead : head)
      expect((await next(run)).ready[0]?.id).toBe('rounds/review')
      await record(run, 'rounds/review', {
        status: 'failed',
        summary: 'gap',
        verdict: 'changes-requested',
        reportPath: '.pair/working/reviews/report.md',
        reviewedHead: round ? fixedHead : head,
        findings,
      })
      expect((await next(run)).ready[0]?.id).toBe('rounds/fix')
      await record(run, 'rounds/fix', {
        status: 'ok',
        summary: 'fixed',
        head: fixedHead,
        resolutions: [{ id: 'a', status: 'resolved', reason: 'fixed' }],
      })
    }
    await recordClassify(run, 'rounds/classify', fixedHead)
    const finalReview = (await next(run)).ready[0]
    expect(finalReview).toMatchObject({ kind: 'review', inputs: { head: fixedHead } })
    await record(
      run,
      finalReview!.id,
      verdict === 'approved'
        ? {
            status: 'ok',
            summary: 'approved',
            verdict,
            reportPath: '.pair/working/reviews/report.md',
            reviewedHead: fixedHead,
            findings: [],
          }
        : {
            status: 'failed',
            summary: 'gap remains',
            verdict,
            reportPath: '.pair/working/reviews/report.md',
            reviewedHead: fixedHead,
            findings,
          },
    )
    const count = { approved: 0, 'changes-requested': 1 }[verdict]
    expect(findingCountsOf(run, finalReview!.id)).toMatchObject({
      open: count,
      blockingOpen: count,
    })
    const result = await next(run)
    if (verdict === 'approved') expect(result.ready[0]?.id).toBe('checks')
    else {
      expect(['parked', 'failed']).toContain(result.run)
      expect(result.ready).toEqual([])
      const state = JSON.parse(run.files.readFileSync(`${dir}/state.json`))
      expect(state.steps[finalReview!.id].outputs.findings).toEqual([
        { ...findings[0], origin: 'carried' },
      ])
    }
  },
)

it('full default configurations match expanded aliases (R763-01, #700 AC-2)', async () => {
  const { parseConfiguration, checkAgainstEngines } = await import('../../src/configuration')
  const root = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair')
  const source = (name: string) =>
    readFileSync(resolve(root, `adoption/tech/workflows/${name}.yaml`), 'utf8')
  const workflow = validate(source('full'), 'full.yaml', {
    skillExists: name => !['refinement', 'delivery', 'classify-risk'].includes(name),
    gateKeys: ['gate-pr', 'target:pr'],
    launchInputs: ['card'],
    isSafeText: () => true,
    resolveWorkflow: name => ({ file: `${name}.yaml`, text: source(name) }),
  }).workflow!
  const defaults = JSON.parse(readFileSync(resolve(root, 'defaults/pair.config.json'), 'utf8'))
  for (const name of Object.values(defaults.workflows.full.configuration) as string[]) {
    const file = resolve(root, `adoption/tech/configurations/${name}.yaml`)
    const configuration = parseConfiguration(readFileSync(file, 'utf8'), file).configuration!
    expect(
      checkAgainstEngines(configuration, {
        file,
        aliases: workflow.aliases,
        steps: workflow.steps,
        facts: {
          known: () => true,
          installed: () => true,
          models: () => undefined,
          supportsEffort: () => true,
        },
      }).errors,
    ).toEqual([])
  }
})

it('validates the documented review and fix example (R763-06, #700 T-5)', async () => {
  const docs = readFileSync(
    resolve(TEST_DIR, '../../../apps/website/content/docs/process-lifecycle/shipped-workflows.mdx'),
    'utf8',
  )
  const section = docs.split('## Review and fix an existing PR')[1]!
  const yaml = section.match(/```yaml\n([\s\S]*?)\n```/)![1]!
  expect(
    validate(yaml, 'review-fix.yaml', {
      skillExists: () => true,
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
    }).errors,
  ).toEqual([])
  const workflow = validate(yaml, 'review-fix.yaml', {
    skillExists: () => true,
    gateKeys: [],
    launchInputs: ['card'],
    isSafeText: () => true,
  }).workflow!
  const { parseConfiguration, checkAgainstEngines } = await import('../../src/configuration')
  const root = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair')
  const defaults = JSON.parse(readFileSync(resolve(root, 'defaults/pair.config.json'), 'utf8'))
  for (const name of Object.values(defaults.workflows.default.configuration) as string[]) {
    const file = resolve(root, `adoption/tech/configurations/${name}.yaml`)
    const configuration = parseConfiguration(readFileSync(file, 'utf8'), file).configuration!
    expect(
      checkAgainstEngines(configuration, {
        file,
        aliases: workflow.aliases,
        steps: workflow.steps,
        facts: {
          known: () => true,
          installed: () => true,
          models: () => undefined,
          supportsEffort: () => true,
        },
      }).errors,
    ).toEqual([])
  }
})

// #752 AC1, AC2, AC4–AC7: exercise the published definitions, not a hand-written route.
const root = resolve(TEST_DIR, '../../knowledge-hub/dataset/.pair')
const sources = [
  'adoption/tech/workflows/delivery.yaml',
  'knowledge/guidelines/collaboration/automation/workflow-examples/delivery.yaml',
]
const H = 'a'.repeat(40)
const H2 = 'b'.repeat(40)
const validation = {
  skillExists: (name: string) => name !== 'classify-risk',
  gateKeys: ['target:pr'],
  launchInputs: ['card'],
  isSafeText: () => true,
  resolveWorkflow: (name: string) => ({
    file: `${name}.yaml`,
    text: readFileSync(resolve(root, `adoption/tech/workflows/${name}.yaml`), 'utf8'),
  }),
}

describe('#924 R5 AC2 — resolution must replay review and gates', () => {
  const file = 'delivery.yaml'
  const delivery = readFileSync(resolve(root, 'adoption/tech/workflows', file), 'utf8').replace(
    /^ {2}# (resolve:| {2}.+)$/gm,
    '  $1',
  )
  const verify = `  verify:
    kind: loop
    until: check
    max: 2
    on-max: fail
    steps:
      check: { kind: generic, skill: verify }
  checks:`
  const extraLoop = delivery.replace('  checks:', verify)

  it('accepts the documented opt-in', () => {
    const result = validate(delivery, file, validation)
    expect(result.errors).toEqual([])
    expect(result.workflow?.steps.find(step => step.id === 'resolve')?.return?.step).toBe('rounds')
  })

  it.each([
    ['a non-review loop', extraLoop.replaceAll('step: rounds', 'step: verify')],
    ['different loops', extraLoop.replace('step: rounds', 'step: verify')],
    [
      'a skippable gate',
      delivery.replace(
        '  checks:',
        '  checks:\n    when: { output: rounds.status, is: [exhausted] }',
      ),
    ],
  ])('rejects a return through %s', (_case, text) => {
    expect(validate(text, file, validation).errors).toContainEqual(
      expect.objectContaining({ key: 'steps.resolve', problem: expect.stringMatching(/review/) }),
    )
  })
})

describe.each(sources)('delivery alignment: %s (#752)', path => {
  const text = readFileSync(resolve(root, path), 'utf8')
  const source = expandedWorkflowSource(validate(text, 'delivery.yaml', validation).workflow!, {
    file: 'delivery.yaml',
    text,
  })
  const workflow = () => {
    const result = validate(text, source.file, validation)
    expect(result.errors).toEqual([])
    return result.workflow!
  }

  const hasClassification = workflow().steps.some(step =>
    step.steps?.some(child => child.kind === 'classify'),
  )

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
    if (hasClassification) await recordClassify(run, 'rounds/classify', H)
    const review = (await next(run)).ready[0]!
    expect(review.kind).toBe('review')
    await record(run, review.id, {
      status: 'ok',
      summary: 'approved',
      verdict: 'approved',
      reportPath: '.pair/working/reviews/report.md',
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
    if (hasClassification) await recordClassify(run, 'rounds/classify', H2)
    const review = (await next(run)).ready[0]!
    expect(review.kind).toBe('review')
    expect(review.inputs.head).toBe(H2)
    await record(run, review.id, {
      status: 'ok',
      summary: 'approved',
      verdict: 'approved',
      reportPath: '.pair/working/reviews/report.md',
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
    await record(run, alignment.id, {
      status: 'failed',
      summary: result,
      result,
      handoff: JSON.stringify(
        result === 'conflict'
          ? { status: result, paths: ['src/service.ts'] }
          : { status: result, reason: 'fetch' },
      ),
    })
    const stopped = await next(run)
    expect(stopped.ready).toEqual([])
    expect(stopped.run).not.toBe('running')
  })
})
