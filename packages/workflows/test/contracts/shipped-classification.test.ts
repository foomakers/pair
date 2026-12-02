import { fileSystemService } from '@pair/content-ops'
import { resolve as resolveTestDir } from 'node:path'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { validate } from '../../src/validate'

const TEST_DIR = resolveTestDir(__dirname, '..')

const root = resolve(TEST_DIR, '../../..')
const copies = ['.pair', 'packages/knowledge-hub/dataset/.pair']
const names = ['quick', 'refinement', 'delivery', 'full']
const source = (copy: string, name: string) => {
  const file = resolve(root, copy, 'adoption/tech/workflows', `${name}.yaml`)
  return { file, text: fileSystemService.readFileSync(file) }
}

describe.each(copies)('#713 AC-6 shipped workflows: %s', copy => {
  it.each(names)('%s validates without warnings', name => {
    const { text, file } = source(copy, name)
    const result = validate(text, file, {
      skillExists: name => name.startsWith('pair-'),
      gateKeys: [],
      gateTargets: ['increment', 'pr'],
      launchInputs: ['card'],
      isSafeText: () => true,
      canCommentOnCard: true,
      resolveWorkflow: child => source(copy, child),
    })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('places classification after refinement and disables the embedded classification', () => {
    const { steps } = parse(source(copy, 'refinement').text)
    const ordered = Object.values(steps) as Array<{ kind: string; with?: { classify?: boolean } }>
    const refine = ordered.findIndex(step => step.kind === 'refine-story')
    expect(ordered[refine].with?.classify).toBe(false)
    expect(ordered[refine + 1]?.kind).toBe('classify')
  })

  it('classifies the implemented PR and every reviewed head', () => {
    const { steps } = parse(source(copy, 'delivery').text)
    const ordered = Object.values(steps) as Array<{
      kind: string
      with?: { classify?: boolean }
      steps?: Record<string, { kind: string; with?: { classify?: boolean } }>
    }>
    const implement = ordered.findIndex(step => step.kind === 'implement')
    expect(ordered[implement + 1]?.kind).toBe('loop')
    expect(ordered.filter(step => step.kind === 'classify')).toHaveLength(0)
    const loop = ordered[implement + 1]
    const reviews = [...Object.values(loop.steps ?? {}), ...ordered].filter(
      step => step.kind === 'review',
    )
    expect(reviews).toHaveLength(2)
    expect(reviews.every(review => review.with?.classify !== false)).toBe(true)
  })

  it('keeps quick embedded and composes refinement and delivery in full', () => {
    const quick = parse(source(copy, 'quick').text)
    expect(quick.steps.review.with?.classify).not.toBe(false)
    expect(
      (Object.values(quick.steps) as Array<{ kind: string }>).some(
        step => step.kind === 'classify',
      ),
    ).toBe(false)
    const full = parse(source(copy, 'full').text)
    expect((Object.values(full.steps) as Array<{ uses: string }>).map(step => step.uses)).toEqual([
      'refinement',
      'delivery',
    ])
  })
})
