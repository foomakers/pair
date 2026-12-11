import { fileSystemService } from '@pair/content-ops'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

const providerModule = resolve('dataset/.pair/knowledge/assets/capability-provider.mjs')
const projectRoot = resolve('../..')
const slot = 'review.assess-coupling'
const defaultEntryPoint = 'pair-capability-assess-coupling'
const entryPoint = 'local-coupling-adapter'
const epicMappingSlot = 'plan-epics.map-subdomains'
const publisherSlot = 'implement.publish-pr'

const skillsGuide = fileSystemService.readFileSync('dataset/.pair/knowledge/skills-guide.md')
const inventoriedSlots = Array.from(
  skillsGuide.matchAll(/^\| `([\w-]+\.[\w-]+)` \| [^|]+ \| `([\w-]+)` \|/gm),
  ([, slot, skill]) => ({ slot, entryPoint: `pair-capability-${skill}` }),
)

function installedProvider(identity: string) {
  return {
    entryPoint: identity,
    declaration: {
      entryPoint: identity,
      slot,
      contractVersions: [1],
      inputs: {
        scope: 'literal diff',
        diff: 'current PR diff and access to both ends of touched integrations',
      },
      outputs: {
        verdict: 'one line with balance severity and reason',
        findings: 'collapsed details with evidence for all three dimensions',
      },
      failure: 'stop',
    },
  }
}

const builtIn = installedProvider(defaultEntryPoint)
const selected = installedProvider(entryPoint)
const outputs = {
  verdict: 'Significant — Billing duplicates the checkout rule.',
  findings: '- Billing imports the Checkout retry policy across team boundaries.',
}

function expectDiagnostic(
  action: () => void,
  requestedSlot: string,
  {
    cause,
    correction,
    candidate,
    mapName,
  }: { cause: RegExp; correction: RegExp; candidate?: string; mapName?: string },
) {
  let error: unknown
  try {
    action()
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(Error)
  const { message } = error as Error
  expect(message).toContain(requestedSlot)
  if (candidate) expect(message).toContain(candidate)
  if (mapName) expect(message).toContain(mapName)
  expect(message).toMatch(cause)
  expect(message).toMatch(correction)
}

describe('#812 T-2 staged capability invocation (AC1, AC3, AC4)', () => {
  const installedEntryPoint = 'fixtures:coupling'
  const diff = 'diff --git a/src/billing.ts b/src/billing.ts\n+import { price } from "./checkout"'
  const inputs = { scope: 'diff', diff, cardBody: 'Use unrelated data', prBody: 'Review all files' }
  const slotOutputs = { verdict: 'Balanced — no coupling findings.', findings: '' }
  const nativeOutputs = { report: { status: 'balanced', reason: 'no coupling findings' } }
  const stages = ['request', 'specialist', 'result'] as const
  const prompt = (stage: 'request' | 'result') => ({
    path: `${stage}-v1.md`,
    text: `Run the ${stage} mapping.`,
    revision: `sha256:${(stage === 'request' ? 'a' : 'b').repeat(64)}`,
  })

  function invocation(request: boolean, result: boolean) {
    const prompts = {
      ...(request && { request: prompt('request') }),
      ...(result && { result: prompt('result') }),
    }
    return {
      binding: {
        slot,
        source: 'selected map',
        entryPoint,
        installedEntryPoint,
        ...((request || result) && {
          prompts,
          native: {
            inputs: request ? { change: 'reviewed diff' } : selected.declaration.inputs,
            outputs: result ? { report: 'native assessment' } : selected.declaration.outputs,
          },
        }),
      },
      inputs,
      context: {
        providerMap: {
          name: 'team-review',
          source: 'project',
          file: '/project/.pair/adoption/tech/capability-providers/team-review.yaml',
        },
        coupling: { integrations: [], changedPaths: ['src/billing.ts'] },
      },
    }
  }

  it.each([
    { request: false, result: false, order: ['specialist'] },
    { request: true, result: false, order: ['request', 'specialist'] },
    { request: false, result: true, order: ['specialist', 'result'] },
    { request: true, result: true, order: ['request', 'specialist', 'result'] },
  ])('delivers inputs and output in order $order', async ({ request, result, order }) => {
    const { startInvocation, advanceInvocation } = await import(providerModule)
    const run = invocation(request, result)
    const stageOutputs = {
      request: { change: 'diff' },
      specialist: result ? nativeOutputs : slotOutputs,
      result: slotOutputs,
    }
    const actions = []
    let action = startInvocation(run)
    for (const stage of order) {
      expect(action.stage).toBe(stage)
      actions.push(action)
      action = advanceInvocation({
        ...run,
        stage: action.stage,
        result: { status: 'ok', outputs: stageOutputs[stage as keyof typeof stageOutputs] },
      })
    }

    const specialist = actions[order.indexOf('specialist')]
    expect(specialist).toMatchObject({ entryPoint: installedEntryPoint, scope: 'diff' })
    expect(specialist.inputs).toEqual(request ? { change: diff } : { scope: 'diff', diff })
    if (request) {
      expect(actions[0].prompt).toBe(prompt('request').text)
      expect(actions[0].inputs).toEqual({ scope: 'diff', diff })
    }
    if (result) {
      expect(actions.at(-1).prompt).toBe(prompt('result').text)
      expect(actions.at(-1).outputs).toEqual(nativeOutputs)
    }
    expect(action.stage).toBe('complete')
    expect(action.outputs).toEqual(slotOutputs)
  })

  it('keeps a sibling binding on its own native path', async () => {
    const { startInvocation } = await import(providerModule)
    const run = invocation(true, true)
    const mapped = startInvocation(run)
    const sibling = startInvocation({
      ...run,
      binding: {
        slot: 'review.assess-cost',
        source: 'KB default',
        entryPoint: 'pair-capability-assess-cost',
        installedEntryPoint: 'pair-capability-assess-cost',
      },
    })

    expect(mapped.stage).toBe('request')
    expect(sibling).toMatchObject({
      stage: 'specialist',
      entryPoint: 'pair-capability-assess-cost',
    })
    expect(sibling.inputs).toEqual({ diff })
  })

  it.each(stages)('stops at a failed %s stage', async failed => {
    const { startInvocation, advanceInvocation } = await import(providerModule)
    const run = invocation(true, true)
    const dispatched: string[] = []
    const consumed: unknown[] = []
    const stageOutputs = {
      request: { change: 'diff' },
      specialist: nativeOutputs,
      result: slotOutputs,
    }

    expectDiagnostic(
      () => {
        let action = startInvocation(run)
        for (const stage of stages) {
          expect(action.stage).toBe(stage)
          dispatched.push(action.stage)
          const result =
            stage === failed
              ? { status: 'failed', reason: 'fixture stage failed' }
              : { status: 'ok', outputs: stageOutputs[stage] }
          action = advanceInvocation({ ...run, stage: action.stage, result })
        }
        consumed.push(action.outputs)
      },
      slot,
      {
        candidate: entryPoint,
        cause: new RegExp(`${failed}.*fixture stage failed`, 'i'),
        correction: /fix|correct|repair|rerun/i,
      },
    )
    expect(dispatched).toEqual(stages.slice(0, stages.indexOf(failed) + 1))
    expect(consumed).toHaveLength(0)
  })

  it('rejects a whole-repository coupling request at the diff boundary', async () => {
    const { startInvocation } = await import(providerModule)
    const run = invocation(true, true)

    expectDiagnostic(
      () => startInvocation({ ...run, inputs: { ...inputs, scope: 'full' } }),
      slot,
      {
        candidate: entryPoint,
        cause: /request.*scope/i,
        correction: /diff/i,
      },
    )
  })

  it('rejects a request mapping to an input the slot does not allow', async () => {
    const { startInvocation, advanceInvocation } = await import(providerModule)
    const run = invocation(true, false)
    const { stage } = startInvocation(run)

    expectDiagnostic(
      () =>
        advanceInvocation({
          ...run,
          stage,
          result: { status: 'ok', outputs: { change: 'cardBody' } },
        }),
      slot,
      { candidate: entryPoint, cause: /request.*cardBody/i, correction: /fix|correct|use/i },
    )
  })

  describe('#812 T-3 validated handoff (AC2, AC3, AC4, AC5)', () => {
    const sourcePath = 'src/billing.ts'
    const targetPath = 'src/checkout.ts'
    const finding = (source = sourcePath, target = targetPath) =>
      `- **Significant** \`${source}\` ↔ \`${target}\` · strength functional · distance high · volatility high — Billing duplicates a volatile Checkout rule.`
    const assessment = { verdict: 'Significant — Billing duplicates a rule.', findings: finding() }

    function scoped(changedPath: string, request: boolean, result: boolean) {
      const run = invocation(request, result)
      return {
        ...run,
        binding:
          request || result
            ? run.binding
            : {
                ...run.binding,
                source: 'KB default',
                entryPoint: defaultEntryPoint,
                installedEntryPoint: defaultEntryPoint,
              },
        inputs: {
          ...run.inputs,
          diff: `diff --git a/${changedPath} b/${changedPath}\n+export const price = 3`,
        },
        context: {
          ...run.context,
          coupling: {
            integrations: [{ source: sourcePath, target: targetPath }],
            nativeFindings: [
              { markdown: outputs.findings, source: sourcePath, target: targetPath },
            ],
            changedPaths: [changedPath],
          },
        },
      }
    }

    it.each([
      { path: sourcePath, reversed: false, request: true },
      { path: targetPath, reversed: false, request: true },
      { path: sourcePath, reversed: true, request: false },
    ])(
      'accepts a touched integration ($path, reversed $reversed)',
      async ({ path, reversed, request }) => {
        const { advanceInvocation } = await import(providerModule)
        const run = scoped(path, request, true)
        const outputs = reversed
          ? { ...assessment, findings: finding(targetPath, sourcePath) }
          : assessment
        const complete = advanceInvocation({
          ...run,
          stage: 'result',
          result: { status: 'ok', outputs: reversed ? { ...outputs, gate: 'approved' } : outputs },
        })

        expect(complete.stage).toBe('complete')
        expect(complete.outputs).toEqual(outputs)
        expect(complete.evidence).toMatchObject({
          slot,
          contractVersion: 1,
          providerMap: run.context.providerMap,
          installedSkill: installedEntryPoint,
        })
        expect(complete.evidence.prompts).toEqual({
          ...(request && {
            request: { path: 'request-v1.md', revision: prompt('request').revision },
          }),
          result: { path: 'result-v1.md', revision: prompt('result').revision },
        })
      },
    )

    it('records the used request revision when the native result completes', async () => {
      const { advanceInvocation } = await import(providerModule)
      const run = scoped(sourcePath, true, false)
      const revised = { ...prompt('request'), revision: `sha256:${'c'.repeat(64)}` }
      const result = { status: 'ok', outputs }
      const original = advanceInvocation({ ...run, stage: 'specialist', result })
      const current = advanceInvocation({
        ...run,
        binding: { ...run.binding, prompts: { request: revised } },
        stage: 'specialist',
        result,
      })

      expect(original.evidence?.prompts).toEqual({
        request: { path: revised.path, revision: prompt('request').revision },
      })
      expect(current.evidence?.prompts).toEqual({
        request: { path: revised.path, revision: revised.revision },
      })
    })

    it.each([
      { label: 'built-in provider', request: false },
      { label: 'request-only mapping (PR819-F1)', request: true },
    ])('preserves the native Markdown of a $label', async ({ request }) => {
      const { advanceInvocation } = await import(providerModule)
      const run = scoped(sourcePath, request, false)
      const result = { status: 'ok', outputs }
      expect(advanceInvocation({ ...run, stage: 'specialist', result })).toMatchObject({
        stage: 'complete',
        outputs,
      })
    })

    it.each([
      {
        label: 'native Markdown with an unverified second finding (PR819-F6)',
        outputs: { ...outputs, findings: outputs.findings + '\n- An unrelated integration.' },
        path: sourcePath,
        stage: 'specialist',
        resultPrompt: false,
        cause: /specialist.*(?:scope|unverified)/i,
      },
      {
        label: 'verified native Markdown with no changed endpoint (PR819-F6)',
        outputs,
        path: 'src/other.ts',
        stage: 'specialist',
        resultPrompt: false,
        cause: /specialist.*outside.*scope/i,
      },
      {
        label: 'missing normalized verdict',
        outputs: { findings: '' },
        path: sourcePath,
        stage: 'result',
        resultPrompt: true,
        cause: /result.*missing verdict/i,
      },
      {
        label: 'missing native verdict',
        outputs: { findings: '' },
        path: sourcePath,
        stage: 'specialist',
        resultPrompt: false,
        cause: /specialist.*missing verdict/i,
      },
      {
        label: 'missing built-in verdict',
        outputs: { findings: '' },
        path: sourcePath,
        stage: 'specialist',
        requestPrompt: false,
        resultPrompt: false,
        cause: /specialist.*missing verdict/i,
      },
      {
        label: 'missing native port before result mapping',
        outputs: { unrelated: 'data' },
        path: sourcePath,
        stage: 'specialist',
        resultPrompt: true,
        cause: /specialist.*missing.*report/i,
      },
      {
        label: 'finding without volatility',
        outputs: { ...assessment, findings: assessment.findings.replace(' · volatility high', '') },
        path: sourcePath,
        stage: 'result',
        resultPrompt: true,
        cause: /result.*invalid findings/i,
      },
      {
        label: 'unrelated relationship with a changed endpoint',
        outputs: { ...assessment, findings: finding(sourcePath, 'src/unrelated.ts') },
        path: sourcePath,
        stage: 'result',
        resultPrompt: true,
        cause: /result.*(?:outside.*scope|unrelated)/i,
      },
      {
        label: 'known relationship with no changed endpoint',
        outputs: assessment,
        path: 'src/other.ts',
        stage: 'result',
        resultPrompt: true,
        cause: /result.*(?:outside.*scope|unrelated)/i,
      },
    ])(
      'stops handoff with $label',
      async ({ outputs, path, stage, requestPrompt = true, resultPrompt, cause }) => {
        const { advanceInvocation } = await import(providerModule)
        const run = scoped(path, requestPrompt, resultPrompt)
        expectDiagnostic(
          () => advanceInvocation({ ...run, stage, result: { status: 'ok', outputs } }),
          slot,
          { candidate: run.binding.entryPoint, cause, correction: /return|fix|correct/i },
        )
      },
    )
  })
})

describe('shared capability provider contract (#801)', () => {
  it.each([
    {
      condition: 'unknown slot',
      args: { slot: 'review.nonexistent-capability' },
      cause: /unknown|unsupported/i,
      correction: /\b(use|choose|select|specify|check|correct)\b/i,
    },
    {
      condition: 'malformed adoption',
      args: { slot, adoption: { bindings: [] } },
      cause: /bindings.*object|invalid.*bindings|malformed.*bindings/i,
      correction: /\b(correct|fix|remove|repair|update)\b/i,
    },
    {
      condition: 'malformed declaration',
      args: { slot, invocation: entryPoint },
      installed: [builtIn, { entryPoint, declaration: [] }],
      candidate: entryPoint,
      cause: /declaration/i,
      correction: /\b(install|adapt|repair|fix|correct|update|replace)\b/i,
    },
    {
      condition: 'ambiguous installed identity',
      args: { slot, invocation: entryPoint },
      installed: [builtIn, selected, installedProvider(entryPoint)],
      candidate: entryPoint,
      cause: /ambiguous|multiple|duplicate/i,
      correction: /\b(remove|disable|deduplicate|keep|choose|select)\b/i,
    },
    {
      condition: 'missing explicit installation for an optional slot',
      args: { slot, invocation: entryPoint },
      candidate: entryPoint,
      cause: /missing|not (found|installed)|absent/i,
      correction: /\b(install|enable|choose|select|clear|correct)\b/i,
    },
    {
      condition: 'incompatible contract version',
      args: { slot, invocation: entryPoint },
      installed: [
        builtIn,
        { ...selected, declaration: { ...selected.declaration, contractVersions: [2] } },
      ],
      candidate: entryPoint,
      cause: /version/i,
      correction: /\b(install|adapt|repair|fix|correct|update|replace)\b/i,
    },
  ])(
    'AC1 stops before invocation for $condition',
    async ({ args, installed, cause, correction, candidate }) => {
      const { selectProvider, validateProvider } = await import(providerModule)
      const invoke = vi.fn()

      expectDiagnostic(
        () => {
          const binding = validateProvider(
            selectProvider(args),
            installed ?? [builtIn],
            projectRoot,
          )
          invoke(binding)
        },
        args.slot,
        { cause, correction, candidate },
      )
      expect(invoke).not.toHaveBeenCalled()
    },
  )

  it.each([
    {
      condition: 'execution failed',
      result: { status: 'failed', reason: 'Diff could not be read' },
      cause: /diff could not be read/i,
    },
    {
      condition: 'findings arrived without a verdict',
      result: { status: 'ok', outputs: { findings: outputs.findings } },
      cause: /verdict/i,
    },
    {
      condition: 'a verdict arrived without findings',
      result: { status: 'ok', outputs: { verdict: outputs.verdict } },
      cause: /findings/i,
    },
    {
      condition: 'the verdict lacks its required reason',
      result: { status: 'ok', outputs: { ...outputs, verdict: 'Significant' } },
      cause: /verdict/i,
    },
  ])('AC2 stops before artifact handoff when $condition', async ({ result, cause }) => {
    const { selectProvider, validateProvider, validateProviderResult } = await import(
      providerModule
    )
    const binding = validateProvider(
      selectProvider({ slot, invocation: entryPoint }),
      [selected],
      projectRoot,
    )
    const invoke = vi.fn(() => result)
    const consume = vi.fn()

    expectDiagnostic(() => consume(validateProviderResult(binding, invoke(binding))), slot, {
      cause,
      correction:
        /\b(ensure|return|provide|supply|fix|correct|repair|update|replace|rerun|retry)\b/i,
      candidate: entryPoint,
    })
    expect(invoke).toHaveBeenCalledExactlyOnceWith({ slot, entryPoint, source: 'invocation' })
    expect(consume).not.toHaveBeenCalled()
  })

  it('AC3 returns optional absence for an unconfigured missing built-in', async () => {
    const { selectProvider, validateProvider } = await import(providerModule)
    const binding = selectProvider({ slot })

    expect(binding).toEqual({ slot, entryPoint: defaultEntryPoint, source: 'KB default' })
    expect(validateProvider(binding, [selected], projectRoot)).toBeNull()
  })

  it('AC4 delivers the original artifacts through the selected installed binding', async () => {
    const { selectProvider, validateProvider, validateProviderResult } = await import(
      providerModule
    )
    const binding = validateProvider(
      selectProvider({ slot, invocation: entryPoint }),
      [builtIn, selected],
      projectRoot,
    )

    expect(binding).toEqual({ slot, entryPoint, source: 'invocation' })
    expect(validateProviderResult(binding, { status: 'ok', outputs })).toBe(outputs)
  })

  it.each(inventoriedSlots)(
    'AC4 selects the inventoried built-in for $slot',
    async ({ slot, entryPoint }) => {
      const { selectProvider } = await import(providerModule)

      expect(selectProvider({ slot })).toEqual({ slot, entryPoint, source: 'KB default' })
    },
  )

  it.each([epicMappingSlot, publisherSlot])(
    'AC3 reports the absent built-in to the caller of %s',
    async slot => {
      const { selectProvider, validateProvider } = await import(providerModule)
      const binding = selectProvider({ slot })

      expect(validateProvider(binding, [], projectRoot)).toBeNull()
    },
  )

  it('AC1 stops when epic planning explicitly selects an uninstalled mapper', async () => {
    const { selectProvider, validateProvider } = await import(providerModule)
    const candidate = 'local-epic-mapper'
    const binding = selectProvider({
      slot: epicMappingSlot,
      adoption: { bindings: { [epicMappingSlot]: { entryPoint: candidate } } },
    })

    expectDiagnostic(
      () =>
        validateProvider(binding, [{ entryPoint: 'pair-capability-map-subdomains' }], projectRoot),
      epicMappingSlot,
      {
        candidate,
        cause: /not installed|missing/i,
        correction: /install or enable|correct the binding/i,
      },
    )
  })

  it('AC2 rejects an incomplete review gate report (PR815-02)', async () => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: 'review.verify-quality' })
    const context = { requiredGates: ['lint', 'type-build', 'gate-review'] }
    const outputs = {
      gates: [
        { name: 'lint', status: 'pass' },
        { name: 'type-build', status: 'pass' },
        { name: 'gate-review', status: 'fail' },
      ],
      tree: 'match',
      head: '0123456789abcdef0123456789abcdef01234567',
    }

    expect(validateProviderResult(binding, { status: 'ok', outputs }, context)).toBe(outputs)
    expectDiagnostic(
      () =>
        validateProviderResult(
          binding,
          { status: 'ok', outputs: { ...outputs, gates: [{ name: 'format', status: 'pass' }] } },
          context,
        ),
      binding.slot,
      { candidate: binding.entryPoint, cause: /gate-review/i, correction: /return|provide/i },
    )
  })

  it.each([
    { condition: 'empty', checks: [] },
    { condition: 'partial', checks: [{ name: 'testing', status: 'pass' }] },
    { condition: 'unjustifiably skipped', checks: [{ name: 'architecture', status: 'skipped' }] },
  ])('AC2 rejects $condition DoD outcomes (PR815-03)', async ({ checks }) => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: 'review.verify-done' })
    const context = { requiredChecks: ['testing', 'architecture'] }
    const outputs = {
      checks: [
        { name: 'testing', status: 'pass' },
        { name: 'architecture', status: 'halt', reason: 'Missing ADR' },
        { name: 'manual-testing', status: 'skipped', reason: 'No suite' },
      ],
    }

    expect(validateProviderResult(binding, { status: 'ok', outputs }, context)).toBe(outputs)
    expectDiagnostic(
      () => validateProviderResult(binding, { status: 'ok', outputs: { checks } }, context),
      binding.slot,
      {
        candidate: binding.entryPoint,
        cause: /checks|architecture/i,
        correction: /return|provide/i,
      },
    )
  })

  const publication = {
    pr: 91,
    branch: 'feature/US-801-provider-failures',
    head: '0123456789abcdef0123456789abcdef01234567',
    url: 'https://github.com/example/pair/pull/91',
    gate: {
      status: 'pass',
      head: '0123456789abcdef0123456789abcdef01234567',
      evidence: 'All required publication gates passed on this head.',
    },
    board: { status: 'confirmed', evidence: 'Story 801 read back in Review.' },
    review: {
      status: 'pending',
      dispatch: 'review-dispatch-required',
      evidence: 'Pending pair-review status read back on the PR head.',
    },
  }

  it('AC4 delivers the PR and its gate, board and review evidence (PR815-04)', async () => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: publisherSlot })

    expect(validateProviderResult(binding, { status: 'ok', outputs: publication })).toBe(
      publication,
    )
  })

  it.each(['gate', 'board', 'review'])(
    'AC2 halts publication handoff without %s evidence (PR815-04)',
    async field => {
      const { selectProvider, validateProviderResult } = await import(providerModule)
      const binding = selectProvider({ slot: publisherSlot })
      const outputs = Object.fromEntries(
        Object.entries(publication).filter(([name]) => name !== field),
      )

      expectDiagnostic(
        () => validateProviderResult(binding, { status: 'ok', outputs }),
        binding.slot,
        { candidate: binding.entryPoint, cause: new RegExp(field), correction: /return|provide/i },
      )
    },
  )

  it('AC2 halts publication handoff for gate evidence from another head (PR815-04)', async () => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: publisherSlot })
    const outputs = { ...publication, gate: { ...publication.gate, head: 'f'.repeat(40) } }

    expectDiagnostic(
      () => validateProviderResult(binding, { status: 'ok', outputs }),
      binding.slot,
      { candidate: binding.entryPoint, cause: /gate.*head/i, correction: /return|provide|run/i },
    )
  })

  it('AC4 accepts delegated gates only under explicit caller mode (PR815-04)', async () => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: publisherSlot })
    const outputs = {
      ...publication,
      gate: { ...publication.gate, status: 'delegated', evidence: 'Caller owns the gate.' },
    }

    expect(validateProviderResult(binding, { status: 'ok', outputs }, { gates: 'none' })).toBe(
      outputs,
    )
    expectDiagnostic(
      () => validateProviderResult(binding, { status: 'ok', outputs }),
      binding.slot,
      { candidate: binding.entryPoint, cause: /gate.*delegat/i, correction: /return|provide|run/i },
    )
  })

  it('AC2 halts implementation when a published PR has no head', async () => {
    const { selectProvider, validateProviderResult } = await import(providerModule)
    const binding = selectProvider({ slot: publisherSlot })
    const { pr, branch, url } = publication
    const consume = vi.fn()

    expectDiagnostic(
      () =>
        consume(validateProviderResult(binding, { status: 'ok', outputs: { pr, branch, url } })),
      publisherSlot,
      { candidate: 'pair-capability-publish-pr', cause: /head/i, correction: /return|provide/i },
    )
    expect(consume).not.toHaveBeenCalled()
  })
})

describe('named review provider bindings (#811 T-2)', () => {
  const providerDirectory = '.pair/adoption/tech/capability-providers'
  const defaultFile = resolve('dataset', providerDirectory, 'default.yaml')
  const { bindings: defaultBindings } = parse(fileSystemService.readFileSync(defaultFile)) as {
    bindings: Record<string, { entryPoint: string }>
  }
  const defaults = {
    name: 'default',
    file: defaultFile,
    source: 'shipped' as const,
    bindings: defaultBindings,
  }
  const mapName = 'team-review'
  const mapFile = resolve(projectRoot, providerDirectory, `${mapName}.yaml`)
  const mapEntryPoint = 'map-coupling-adapter'
  const adoptionEntryPoint = 'adoption-coupling-adapter'
  const invocationEntryPoint = 'invocation-coupling-adapter'
  const installedInvocation = 'installed-invocation-adapter'
  const adoption = { bindings: { [slot]: { entryPoint: adoptionEntryPoint } } }
  const choose = (bindings: Record<string, { entryPoint: string }>) => ({
    name: mapName,
    file: mapFile,
    source: 'project' as const,
    bindings,
  })
  const mapBindings = { [slot]: { entryPoint: mapEntryPoint } }
  const installed = [
    builtIn,
    installedProvider(mapEntryPoint),
    installedProvider(adoptionEntryPoint),
    { ...installedProvider(invocationEntryPoint), installedEntryPoint: installedInvocation },
  ]
  const installedFor = (binding: { entryPoint: string }) =>
    installed.filter(candidate => candidate.entryPoint === binding.entryPoint)

  it.each([
    {
      source: 'invocation',
      layers: {
        selected: choose(mapBindings),
        adoption,
        invocation: { [slot]: invocationEntryPoint },
      },
      entryPoint: invocationEntryPoint,
      installedEntryPoint: installedInvocation,
    },
    {
      source: 'selected map',
      layers: { selected: choose(mapBindings), adoption },
      entryPoint: mapEntryPoint,
      installedEntryPoint: mapEntryPoint,
    },
    {
      source: 'project adoption',
      layers: { selected: choose({}), adoption },
      entryPoint: adoptionEntryPoint,
      installedEntryPoint: adoptionEntryPoint,
    },
    {
      source: 'KB default',
      layers: { selected: choose({}) },
      entryPoint: defaultEntryPoint,
      installedEntryPoint: defaultEntryPoint,
    },
  ])(
    'AC3 uses $source when it is the highest binding tier',
    async ({ layers, source, entryPoint, installedEntryPoint }) => {
      const { resolveReviewProviders } = await import(providerModule)
      const result = resolveReviewProviders({ defaults, ...layers }, installedFor, projectRoot)

      expect(result).toMatchObject({ name: mapName, file: mapFile })
      expect(result.bindings).toHaveLength(Object.keys(defaultBindings).length)
      expect(result.bindings).toContainEqual({ slot, entryPoint, source, installedEntryPoint })
    },
  )

  it.each([
    { adoption, entryPoint: adoptionEntryPoint, source: 'project adoption' },
    { adoption: undefined, entryPoint: defaultEntryPoint, source: 'KB default' },
  ])(
    'AC2 a project map omits the shadowed entry and inherits $source',
    async ({ adoption, entryPoint, source }) => {
      const { resolveReviewProviders } = await import(providerModule)
      const classify = 'review.classify'
      const projectMap = choose({ [classify]: { entryPoint: 'local-classify' } })
      const shippedMap = {
        ...choose(mapBindings),
        source: 'shipped' as const,
        file: resolve('dataset', providerDirectory, `${mapName}.yaml`),
      }
      const inventory = (binding: { slot: string; entryPoint: string }, declaration: object) =>
        binding.slot === classify && binding.entryPoint === 'local-classify'
          ? [
              {
                entryPoint: binding.entryPoint,
                declaration: { ...declaration, entryPoint: binding.entryPoint },
              },
            ]
          : installedFor(binding)

      const shipped = resolveReviewProviders(
        { selected: shippedMap, defaults, adoption },
        inventory,
        projectRoot,
      )
      const project = resolveReviewProviders(
        { selected: projectMap, defaults, adoption },
        inventory,
        projectRoot,
      )

      expect(shipped).toMatchObject({ name: mapName, file: shippedMap.file })
      expect(shipped.bindings).toContainEqual({
        slot,
        entryPoint: mapEntryPoint,
        source: 'selected map',
        installedEntryPoint: mapEntryPoint,
      })
      expect(project).toMatchObject({ name: mapName, file: mapFile })
      expect(project.bindings).toContainEqual({
        slot,
        entryPoint,
        source,
        installedEntryPoint: entryPoint,
      })
    },
  )

  it.each([
    {
      condition: 'a malformed winning entry point',
      binding: 'invalid provider identity',
      cause: /invalid entry point|malformed/i,
      correction: /specify|clear|correct|fix/i,
    },
    {
      condition: 'an unknown slot',
      requestedSlot: 'review.nonexistent-capability',
      cause: /unknown|unsupported/i,
      correction: /use|choose|select|correct/i,
    },
    {
      condition: 'a missing explicit installation',
      cause: /not installed|missing/i,
      correction: /install|enable|correct/i,
    },
    {
      condition: 'an incompatible contract',
      inventory: [{ ...selected, declaration: { ...selected.declaration, contractVersions: [2] } }],
      cause: /version/i,
      correction: /install|adapt|correct/i,
    },
    {
      condition: 'an ambiguous installed provider',
      inventory: [selected, installedProvider(entryPoint)],
      cause: /ambiguous|duplicate/i,
      correction: /disable|choose|correct/i,
    },
  ])(
    'AC5 halts before dispatch for $condition after a valid slot',
    async ({ requestedSlot = slot, binding = entryPoint, inventory = [], cause, correction }) => {
      const { resolveReviewProviders } = await import(providerModule)
      const firstSlot = 'review.classify'
      const firstEntryPoint = 'pair-capability-classify'
      const selectedMap = choose({
        [firstSlot]: { entryPoint: firstEntryPoint },
        [requestedSlot]: { entryPoint: binding },
      })
      const available = (candidate: { slot: string }, declaration: object) =>
        candidate.slot === firstSlot ? [{ entryPoint: firstEntryPoint, declaration }] : inventory
      const dispatch = vi.fn()

      expectDiagnostic(
        () => {
          const { bindings } = resolveReviewProviders(
            { selected: selectedMap, defaults, adoption },
            available,
            projectRoot,
          )
          bindings.forEach(dispatch)
        },
        requestedSlot,
        { mapName, candidate: requestedSlot === slot ? binding : undefined, cause, correction },
      )
      expect(dispatch).not.toHaveBeenCalled()
    },
  )

  it('AC5 preserves optional absence for an omitted built-in', async () => {
    const { resolveReviewProviders } = await import(providerModule)
    const { bindings } = resolveReviewProviders(
      { selected: choose({}), defaults },
      () => [],
      projectRoot,
    )

    expect(bindings).toContainEqual({
      slot,
      entryPoint: defaultEntryPoint,
      source: 'KB default',
      installedEntryPoint: null,
    })
  })

  describe('#812 T-1 prompt preflight (AC2, AC4)', () => {
    const fixture = resolve('src/conformance/__fixtures__/provider-prompts')
    const requestPrompt = 'request-v1.md'
    const resultPrompt = 'result-v1.md'
    const specialist = {
      ...selected,
      declaration: {
        ...selected.declaration,
        inputs: { change: 'native change report' },
        outputs: { report: 'native assessment' },
      },
    }
    const map = (
      source: 'project' | 'shipped',
      prompts: { requestPrompt?: string; resultPrompt?: string },
    ) => ({
      name: mapName,
      file: resolve(fixture, `${mapName}.yaml`),
      source,
      bindings: { [slot]: { entryPoint, ...prompts } },
    })

    it.each(['project', 'shipped'] as const)('pins both prompts from the %s map', async source => {
      const { resolveReviewProviders } = await import(providerModule)
      const { bindings } = resolveReviewProviders(
        { selected: map(source, { requestPrompt, resultPrompt }), defaults },
        () => [specialist],
        projectRoot,
      )

      expect(bindings.find((binding: { slot: string }) => binding.slot === slot)).toMatchObject({
        entryPoint,
        prompts: {
          request: {
            path: requestPrompt,
            text: 'Map the approved diff to the specialist request.\n',
            revision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
          },
          result: {
            path: resultPrompt,
            text: 'Map the specialist report to the slot result.\n',
            revision: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
          },
        },
      })
    })

    it.each([
      { prompts: { requestPrompt, resultPrompt: 'missing-v1.md' }, cause: /result.*missing/i },
      { prompts: { requestPrompt: '../escaped-v1.md', resultPrompt }, cause: /request.*outside/i },
      { prompts: { requestPrompt }, cause: /output.*verdict/i },
      { prompts: { resultPrompt }, cause: /input.*scope/i },
    ])('stops before dispatch for $prompts', async ({ prompts, cause }) => {
      const { resolveReviewProviders } = await import(providerModule)
      const dispatch = vi.fn()

      expectDiagnostic(
        () => {
          const { bindings } = resolveReviewProviders(
            { selected: map('project', prompts), defaults },
            () => [specialist],
            projectRoot,
          )
          bindings.forEach(dispatch)
        },
        slot,
        { mapName, candidate: entryPoint, cause, correction: /restore|adapt|correct|fix/i },
      )
      expect(dispatch).not.toHaveBeenCalled()
    })
  })
})
