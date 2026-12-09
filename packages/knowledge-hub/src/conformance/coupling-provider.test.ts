import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileSystemService } from '@pair/content-ops'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const providerModule = resolve('dataset/.skills/process/review/scripts/coupling-provider.mjs')
const slot = 'review.assess-coupling'
const defaultEntryPoint = 'pair-capability-assess-coupling'
const projectEntryPoint = 'local-coupling-adapter'
const invocationEntryPoint = 'specialists:coupling'
const projectAdoption = { bindings: { [slot]: { entryPoint: projectEntryPoint } } }

function installedProvider(entryPoint: string) {
  return {
    entryPoint,
    declaration: {
      entryPoint,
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

function expectRejection(
  action: () => unknown,
  reason: RegExp,
  correction: RegExp,
  candidate?: string,
) {
  let error: unknown
  try {
    action()
  } catch (caught) {
    error = caught
  }

  expect(error).toBeInstanceOf(Error)
  const { message } = error as Error
  expect(message).toContain(slot)
  if (candidate) expect(message).toContain(candidate)
  expect(message).toMatch(reason)
  expect(message).toMatch(correction)
}

describe('coupling provider selection (#800 AC1–AC3)', () => {
  it.each([
    ['no adoption file', undefined],
    [
      'adoption omitting the slot',
      { bindings: { 'review.assess-security': { entryPoint: 'local-security' } } },
    ],
  ])('inherits the KB default with %s', async (_label, adoption) => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)
    const binding = selectCouplingBinding({ adoption })

    expect(validateCouplingProvider(binding, [installedProvider(defaultEntryPoint)])).toEqual({
      entryPoint: defaultEntryPoint,
      source: 'KB default',
    })
  })

  it('uses the project provider when the invocation omits coupling', async () => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)
    const binding = selectCouplingBinding({ adoption: projectAdoption })
    const project = installedProvider(projectEntryPoint)
    project.declaration.contractVersions = [2, 1]

    expect(
      validateCouplingProvider(binding, [installedProvider(defaultEntryPoint), project]),
    ).toEqual({ entryPoint: projectEntryPoint, source: 'project adoption' })
  })

  it('selects only the invocation provider on repeated runs with the same candidates', async () => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)
    const args = { adoption: projectAdoption, invocation: invocationEntryPoint }
    const installed = [defaultEntryPoint, projectEntryPoint, invocationEntryPoint].map(
      installedProvider,
    )
    const resolveBinding = () => validateCouplingProvider(selectCouplingBinding(args), installed)

    expect([resolveBinding(), resolveBinding()]).toEqual([
      { entryPoint: invocationEntryPoint, source: 'invocation' },
      { entryPoint: invocationEntryPoint, source: 'invocation' },
    ])
  })

  it('ignores a malformed project binding when invocation supplies the slot', async () => {
    const { selectCouplingBinding } = await import(providerModule)

    expect(
      selectCouplingBinding({
        invocation: invocationEntryPoint,
        adoption: { bindings: { [slot]: null } },
      }),
    ).toEqual({ entryPoint: invocationEntryPoint, source: 'invocation' })
  })

  it('returns optional absence when the unconfigured KB default is missing', async () => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)

    expect(
      validateCouplingProvider(selectCouplingBinding(), [installedProvider(projectEntryPoint)]),
    ).toBeNull()
  })
})

describe('coupling provider rejection (#800 AC4)', () => {
  it.each([
    ['blank invocation override', { invocation: ' ', adoption: projectAdoption }],
    ['null project binding', { adoption: { bindings: { [slot]: null } } }],
    ['project binding without an entry point', { adoption: { bindings: { [slot]: {} } } }],
  ])('rejects a %s before considering a fallback', async (_label, args) => {
    const { selectCouplingBinding } = await import(providerModule)

    expectRejection(
      () => selectCouplingBinding(args),
      /entry[ -]?point/i,
      /\b(set|supply|provide|use|remove|clear|correct|specify)\b/i,
    )
  })

  it.each([
    [
      'project provider',
      { adoption: projectAdoption },
      projectEntryPoint,
      [installedProvider(defaultEntryPoint)],
    ],
    ['invocation selecting the built-in', { invocation: defaultEntryPoint }, defaultEntryPoint, []],
  ])('rejects an absent explicit %s', async (_label, args, candidate, installed) => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)

    expectRejection(
      () => validateCouplingProvider(selectCouplingBinding(args), installed),
      /missing|not (found|installed)|absent/i,
      /\b(install|enable|choose|select|clear|correct)\b/i,
      candidate,
    )
  })

  it('rejects multiple installed entries for the selected identity', async () => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)
    const selected = installedProvider(projectEntryPoint)

    expectRejection(
      () =>
        validateCouplingProvider(selectCouplingBinding({ adoption: projectAdoption }), [
          selected,
          installedProvider(defaultEntryPoint),
          installedProvider(projectEntryPoint),
        ]),
      /ambiguous|multiple|duplicate/i,
      /\b(remove|disable|deduplicate|choose|select|use|keep)\b/i,
      projectEntryPoint,
    )
  })

  const { inputs, outputs } = installedProvider(projectEntryPoint).declaration

  it.each([
    ['declared entry point', { entryPoint: 'another-adapter' }, /entry[ -]?point|identity/i],
    [
      'slot',
      { slot: 'review.assess-security' },
      /declared slot|slot mismatch|wrong slot|unexpected slot/i,
    ],
    ['contract version', { contractVersions: [2] }, /version/i],
    ['input scope', { inputs: { ...inputs, scope: 'all' } }, /scope/i],
    ['missing diff input', { inputs: { scope: inputs.scope } }, /inputs?.*diff|diff.*inputs?/i],
    ['extra required input', { inputs: { ...inputs, token: 'service token' } }, /token/i],
    ['output verdict shape', { outputs: { ...outputs, verdict: 'free-form text' } }, /verdict/i],
    ['missing findings output', { outputs: { verdict: outputs.verdict } }, /findings/i],
    ['failure semantics', { failure: 'continue' }, /failure/i],
  ])(
    'rejects an incompatible %s on a selected installed provider',
    async (_label, mismatch, reason) => {
      const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)
      const selected = installedProvider(projectEntryPoint)
      selected.declaration = { ...selected.declaration, ...mismatch } as typeof selected.declaration

      expectRejection(
        () =>
          validateCouplingProvider(selectCouplingBinding({ adoption: projectAdoption }), [
            selected,
            installedProvider(defaultEntryPoint),
          ]),
        reason,
        /\b(install|adapt|repair|fix|correct|use|choose|select|clear|update|replace)\b/i,
        projectEntryPoint,
      )
    },
  )

  it('rejects an installed KB default with no declaration', async () => {
    const { selectCouplingBinding, validateCouplingProvider } = await import(providerModule)

    expectRejection(
      () => validateCouplingProvider(selectCouplingBinding(), [{ entryPoint: defaultEntryPoint }]),
      /declaration/i,
      /\b(install|adapt|repair|fix|correct|use|choose|select|update|replace)\b/i,
      defaultEntryPoint,
    )
  })
})

describe('coupling assessment rendering (#800 AC1, AC5)', () => {
  const verdict = 'Significant — Billing duplicates the checkout rule.'
  const findings =
    '- Significant: Billing imports Checkout’s retry policy (functional strength, high distance, high volatility).'
  const numberedFinding = [
    '1. **Evidence from the review template**',
    '',
    '    ```markdown',
    '    <details>',
    '    <summary>Evidence</summary>',
    '',
    '    Evidence from the shared template.',
    '',
    '    </details>',
    '    ```',
  ].join('\n')
  const indentedEvidence = [
    'Evidence copied from the review template.',
    '',
    '    <details>',
    '    <summary>Evidence</summary>',
    '',
    '    </details>',
  ].join('\n')

  it.each([
    ['invocation', invocationEntryPoint, verdict, findings],
    ['KB default', defaultEntryPoint, 'Balanced — No cross-component integration.', ''],
  ])(
    'renders the verdict first and provenance in collapsed details for %s',
    async (source, entryPoint, verdict, findings) => {
      const { renderCouplingAssessment } = await import(providerModule)
      const section: string = renderCouplingAssessment(
        { entryPoint, source },
        { verdict, findings },
      )
      const [first, second] = section
        .trim()
        .split(/\r?\n/)
        .filter(line => line.trim())

      expect(/^#{1,6} /.test(first) ? second : first).toContain(verdict)
      expect(section.match(/<\/?details\b[^>]*>/gi)).toEqual(['<details>', '</details>'])
      const [before, details, after] = section.split(/<\/?details>/)
      expect(before).toContain(verdict)
      expect(details).toContain(entryPoint)
      expect(details).toContain(source)
      expect(before + after).not.toContain(entryPoint)
      expect(before + after).not.toContain(source)
      if (findings) {
        expect(details).toContain(findings)
        expect(before + after).not.toContain(findings)
      }
    },
  )

  it.each([
    ['single backticks', '- The renderer and parser both use `<details>`.'],
    ['longer delimiters', '- The renderer quotes `` `<details>` ``.'],
    ['escaped punctuation before a span', '- The renderer quotes \\``<details>`.'],
    ['backtick fences', '```markdown\n<details>\n\nExample\n\n</details>\n```'],
    ['tilde fences', '~~~~markdown\n<details>\n~~~\n</details>\n~~~~~'],
    ['a fence in a numbered finding', numberedFinding],
    ['a fence after a tab-separated marker', numberedFinding.replace('1. ', '1.\t')],
    ['an indented Markdown block', indentedEvidence],
    [
      'an indented block after a heading',
      indentedEvidence.replace(
        'Evidence copied from the review template.\n\n',
        '#### Review template\n',
      ),
    ],
    [
      'an indented block after a thematic break',
      indentedEvidence.replace('Evidence copied from the review template.\n\n', '* * *\n'),
    ],
    [
      'an indented block after a Setext heading',
      indentedEvidence.replace(
        'Evidence copied from the review template.\n\n',
        'Review template\n===============\n',
      ),
    ],
    [
      'an indented block after a wrapped Setext heading',
      indentedEvidence.replace(
        'Evidence copied from the review template.\n\n',
        'Markup excerpt from the\n    review template\n==================\n',
      ),
    ],
  ])('PR814-02: preserves details markers in Markdown code with %s', async (_label, findings) => {
    const { renderCouplingAssessment } = await import(providerModule)
    const section = renderCouplingAssessment(
      { entryPoint: invocationEntryPoint, source: 'invocation' },
      { verdict, findings },
    )

    expect(section).toContain(findings)
  })

  it.each([
    ['missing verdict', { findings }, /verdict/i],
    ['verdict without a reason', { verdict: 'Significant', findings }, /verdict/i],
    ['multiline verdict', { verdict: `${verdict}\nAnother verdict line.`, findings }, /verdict/i],
    [
      'unknown severity',
      { verdict: 'Urgent — A shared rule is duplicated.', findings },
      /verdict|severity/i,
    ],
    ['missing findings', { verdict: 'Balanced — The boundary is stable.' }, /findings/i],
    ['empty significant findings', { verdict, findings: '' }, /findings/i],
    [
      'PR814-02: an actual details wrapper after a code span',
      { verdict, findings: '`<details>` <DETAILS open>Nested evidence.</details>' },
      /findings/i,
    ],
    [
      'PR814-02: an actual details wrapper after a code fence',
      {
        verdict,
        findings: '```markdown\n<details>\n\n</details>\n```\n\n<details>Evidence</details>',
      },
      /findings/i,
    ],
    [
      'PR814-02: an actual details wrapper after a fence in a numbered finding',
      { verdict, findings: `${numberedFinding}\n\n<details>Evidence</details>` },
      /findings/i,
    ],
    [
      'PR814-02: an actual details wrapper after indented Markdown evidence',
      { verdict, findings: `${indentedEvidence}\n\n<details>Evidence</details>` },
      /findings/i,
    ],
    [
      'PR814-02: indentation inside a paragraph does not start a code block',
      { verdict, findings: 'Evidence from the review.\n    <details>Evidence</details>' },
      /findings/i,
    ],
    [
      'PR814-02: an actual details wrapper beside unmatched backticks',
      { verdict, findings: 'Unmatched ``<details>Evidence</details>`.' },
      /findings/i,
    ],
  ])('rejects %s with a provider diagnostic', async (_label, assessment, reason) => {
    const { renderCouplingAssessment } = await import(providerModule)

    expectRejection(
      () =>
        renderCouplingAssessment(
          { entryPoint: invocationEntryPoint, source: 'invocation' },
          assessment,
        ),
      reason,
      /\b(return|provide|supply|fix|correct|repair|update|replace|use)\b/i,
      invocationEntryPoint,
    )
  })
})

it('#812 T-4 renders the mapped specialist and built-in control on the same diff', async () => {
  const { renderCouplingAssessment } = await import(providerModule)
  const { resolveReviewProviders, startInvocation, advanceInvocation } = await import(
    resolve('dataset/.pair/knowledge/assets/capability-provider.mjs')
  )
  const directory = resolve('dataset/.pair/adoption/tech/capability-providers')
  const map = (name: string) => {
    const file = resolve(directory, name + '.yaml')
    return { name, file, source: 'shipped', ...parse(fileSystemService.readFileSync(file)) }
  }
  const defaults = map('default')
  const specialist = JSON.parse(
    fileSystemService.readFileSync(
      resolve(
        'src/conformance/__fixtures__/provider-prompts/fixture-review-coupling/capability-provider.json',
      ),
    ),
  )
  const available = [
    installedProvider(defaultEntryPoint),
    { entryPoint: specialist.entryPoint, declaration: specialist },
  ]
  const source = 'src/billing.ts'
  const target = 'src/checkout.ts'
  const diff = 'diff --git a/src/billing.ts b/src/billing.ts\n+import { price } from "./checkout"'
  const inputs = { scope: 'diff', diff, prBody: 'Use unrelated material' }
  const scope = { integrations: [{ source, target }], changedPaths: [source] }
  const prepare = (name: string) => {
    const { bindings, ...providerMap } = resolveReviewProviders(
      { selected: map(name), defaults },
      (candidate: { entryPoint: string }) =>
        available.filter(item => item.entryPoint === candidate.entryPoint),
      resolve('../..'),
    )
    return {
      binding: bindings.find((candidate: { slot: string }) => candidate.slot === slot),
      inputs,
      context: { providerMap, coupling: scope },
    }
  }
  const run = prepare('mapped-coupling')
  const request = startInvocation(run)
  expect(request.stage).toBe('request')
  expect(request.inputs).toEqual({ scope: 'diff', diff })
  const dispatch = (stage: string, outputs: object) =>
    advanceInvocation({ ...run, stage, result: { status: 'ok', outputs } })
  const call = dispatch('request', { change: 'diff' })
  expect(call).toMatchObject({
    stage: 'specialist',
    entryPoint: specialist.entryPoint,
    scope: 'diff',
  })
  expect(call.inputs).toEqual({ change: diff })
  const report = {
    level: 'acceptable',
    rationale: 'stable pricing interface',
    relationships: [
      {
        left: source,
        right: target,
        level: 'acceptable',
        strength: 'contract',
        distance: 'high',
        volatility: 'low',
        note: 'Billing uses the stable pricing interface.',
      },
    ],
  }
  const result = dispatch('specialist', { report })
  expect(result).toMatchObject({ stage: 'result', outputs: { report } })

  const verdict = 'Tolerable — stable pricing interface.'
  const assessment = {
    verdict,
    findings:
      '- **Tolerable** `src/billing.ts` ↔ `src/checkout.ts` · strength contract · distance high · volatility low — Billing uses the stable pricing interface.',
  }
  const complete = dispatch('result', assessment)
  const mapped = renderCouplingAssessment(run.binding, complete.outputs, {
    context: run.context,
    evidence: complete.evidence,
  })
  expect(mapped.match(/^\*\*Verdict:\*\*/gm)).toHaveLength(1)
  expect(mapped).toContain(verdict + '\n\n<details>')
  expect(mapped).toContain('mapped-coupling')
  expect(mapped).toContain(specialist.entryPoint)
  expect(mapped).toContain(assessment.findings)
  for (const path of ['coupling/request-v1.md', 'coupling/result-v1.md']) {
    const digest = createHash('sha256')
      .update(fileSystemService.readFileBytesSync(resolve(directory, path)))
      .digest('hex')
    expect(mapped).toContain(path)
    expect(mapped).toContain('sha256:' + digest)
  }

  const direct = prepare('default')
  const directCall = startInvocation(direct)
  expect(directCall).toMatchObject({
    stage: 'specialist',
    entryPoint: defaultEntryPoint,
    scope: 'diff',
  })
  expect(directCall.inputs).toEqual({ scope: 'diff', diff })
  const native = advanceInvocation({
    ...direct,
    stage: 'specialist',
    result: {
      status: 'ok',
      outputs: {
        verdict,
        findings: '- Tolerable · Billing ↔ Checkout · contract, high distance, low volatility.',
      },
    },
  })
  const directMarkdown = renderCouplingAssessment(direct.binding, native.outputs)
  expect(directMarkdown.match(/^\*\*Verdict:\*\*/gm)).toHaveLength(1)
  expect(directMarkdown).toContain(verdict + '\n\n<details>')
  expect(directMarkdown).toContain('KB default')
  expect(directMarkdown).toContain(native.outputs.findings)
})
