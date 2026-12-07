import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const providerModule = resolve('dataset/.pair/knowledge/assets/capability-provider.mjs')
const projectRoot = resolve('../..')
const slot = 'review.assess-coupling'
const defaultEntryPoint = 'pair-capability-assess-coupling'
const entryPoint = 'local-coupling-adapter'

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
  { cause, correction, candidate }: { cause: RegExp; correction: RegExp; candidate?: string },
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
  expect(message).toMatch(cause)
  expect(message).toMatch(correction)
}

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
})
