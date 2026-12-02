import { describe, it, expect, vi } from 'vitest'
import * as inv from './inventory'
import {
  parseTests,
  summarize,
  gateViolations,
  levelOf,
  moduleOf,
  buildInventory,
} from './inventory'
import { execFileSync } from 'child_process'
import { fileSystemService, InMemoryFileSystemService } from '@pair/content-ops'
import { tmpdir } from 'os'
import { join } from 'path'
import { readFileSync } from 'fs'

const src = `
describe('billing', () => {
  describe('total', () => {
    it('applies discount', () => { expect(1).toBe(1); expect(2).toBe(2) })
    it('logs only', () => { console.log('x') })
    it.${'skip'}('skipped', () => { expect(1).toBe(1) })
    it.${'only'}('focused', () => { expect(1).toBe(1) })
    it.each([1, 2])('param %s', n => { expect(n).toBeTruthy() })
    it('mocks', () => { const f = vi.fn(); f(); expect(f).toHaveBeenCalled() })
  })
})
it('applies discount', () => { expect(1).toBe(1) })
it('applies discount', () => { expect(1).toBe(1) })
`

describe('parseTests', () => {
  const r = parseTests('packages/a/src/x.test.ts', src)
  const by = (s: string) => r.find(t => t.test_id.endsWith(s))!

  it('builds stable ids with describe path and disambiguates duplicates', () => {
    expect(by('billing > total > applies discount').assertions).toBe(2)
    expect(r.map(t => t.test_id)).toContain('packages/a/src/x.test.ts::applies discount#2')
  })
  it('flags zero assertions, skip, only, parametrized, mocks', () => {
    expect(by('logs only').assertions).toBe(0)
    expect(by('skipped').skipped).toBe(true)
    expect(by('focused').focused).toBe(true)
    expect(by('param %s').parametrized).toBe(true)
    expect(by('mocks').mocks).toBe(1)
  })
  it('marks runner signals not measured, never estimated', () => {
    expect(by('logs only').duration_ms_median).toBe('not measured')
  })
  it('reconciles counts and gate violations', () => {
    expect(summarize(r)['packages/a'].unit).toBe(r.length)
    const g = gateViolations(r)
    expect(g.G1).toHaveLength(1)
    expect(g.G2).toHaveLength(2)
  })
})

describe('level/module', () => {
  it.each([
    ['apps/website/e2e/a.spec.ts', 'e2e', 'apps/website'],
    ['packages/x/test/integration/a.test.ts', 'integration', 'packages/x'],
    ['.claude/workflows/a.test.mjs', 'unit', '.claude/workflows'],
    ['qa/a.test.mjs', 'unit', 'qa'],
  ])('%s', (f, l, m) => {
    expect(levelOf(f)).toBe(l)
    expect(moduleOf(f)).toBe(m)
  })
})

describe('inventory.controls', () => {
  const F = 'packages/a/src/x.test.ts'
  const SKIP = 'skip'
  const ONLY = 'only'

  const one = (src: string) => {
    const r = parseTests(F, src)
    return { r, g: gateViolations(r) }
  }

  describe('controls (already correct, must stay)', () => {
    it('c-r0-1a zero-assertion test with timeout stays in G1', () => {
      const { r, g } = one(`it('x', () => { run() }, 10_000)`)
      expect(r[0].assertions).toBe(0)
      expect(g.G1).toEqual([r[0].test_id])
    })
    it('c-r0-1b callback in last position counts expects', () => {
      const { r } = one(`it('x', () => { expect(1).toBe(1); expect(2).toBe(2) })`)
      expect(r[0].assertions).toBe(2)
    })
    it('c-r0-2a plain it skip is skipped and G2', () => {
      const { r, g } = one(`it.${SKIP}('i', () => { expect(1).toBe(1) })`)
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('c-r0-2b sibling outside a skipped describe is not skipped', () => {
      const { r } = one(
        `describe.${SKIP}('s', () => { it('a', () => { expect(1).toBe(1) }) })\nit('b', () => { expect(1).toBe(1) })`,
      )
      expect(r.find(t => t.test_id.endsWith('::b'))?.skipped).toBe(false)
    })
    it('c-r0-3a array it.each stays one parametrized record', () => {
      const { r } = one(`it.each([1, 2])('p %s', n => { expect(n).toBeTruthy() })`)
      expect(r).toHaveLength(1)
      expect(r[0].parametrized).toBe(true)
    })
    it('c-r0-3b describe path builds ids', () => {
      const { r } = one(`describe('d', () => { it('t', () => { expect(1).toBe(1) }) })`)
      expect(r[0].test_id).toBe(`${F}::d > t`)
    })
    it('c-r0-1c options-object in the middle: callback still counted, not G1', () => {
      const { r, g } = one(`it('x', { timeout: 1 }, () => { expect(1).toBe(1) })`)
      expect(r[0].assertions).toBe(1)
      expect(g.G1).toEqual([])
    })
    it('c-r0-2c plain it only is focused and G2', () => {
      const { r, g } = one(`it.${ONLY}('i', () => { expect(1).toBe(1) })`)
      expect(r[0].focused).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('c-r0-2d plain Playwright test skip/only forms flagged', () => {
      const { r } = one(
        `test.${SKIP}('a', () => { expect(1).toBe(1) })\ntest.${ONLY}('b', () => { expect(1).toBe(1) })`,
      )
      expect(r[0].skipped).toBe(true)
      expect(r[1].focused).toBe(true)
    })
  })
})

describe('inventory.helpers', () => {
  const one = (src: string) => parseTests('packages/a/src/x.test.ts', src)[0]!

  describe('assertions delegated to helpers (U2 must not flag them)', () => {
    it('counts assertions inside a same-file helper function the test calls', () => {
      const r = one(`function check2(v) { expect(v).toBe(1) }
      it('t', () => { check2(1) })`)
      expect(r.assertions).toBe(1)
    })
    it('follows helper arrow functions transitively and survives recursion', () => {
      const r = one(`const a = (v) => { b(v); a(v) }
      const b = (v) => { expect(v).toBe(1) }
      it('t', () => { a(1) })`)
      expect(r.assertions).toBe(1)
    })
    it('counts assertion-named imported helpers (expectX, assertX, checkX)', () => {
      expect(one(`it('t', () => { expectNoViolations(page) })`).assertions).toBe(1)
      expect(one(`it('t', () => { assertShape(x) })`).assertions).toBe(1)
      expect(one(`it('t', () => { checkA11y(page) })`).assertions).toBe(1)
    })
    it('does not count ordinary calls that merely start with the same letters', () => {
      expect(one(`it('t', () => { checkout(); shoulder(); expected(1) })`).assertions).toBe(0)
    })
    it('a test calling only non-asserting helpers stays at 0', () => {
      const r = one(`function setup() { return 1 }
      it('t', () => { setup() })`)
      expect(r.assertions).toBe(0)
    })
  })
})

describe('inventory.policy.consumers', () => {
  const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = fileSystemService

  type Policy = { maxMockAssertionRatio: number }
  type Api = {
    loadPolicy: (file: string, fs: InMemoryFileSystemService) => Policy
    gateViolations: (r: inv.TestRecord[], p: Policy) => { G1: string[]; U4: string[] }
  }
  const api = inv as unknown as Api
  const POLICY_REL = 'docs/testing/test-policy.config.json'
  const TEST_REL = 'packages/a/src/x.test.ts'
  // 3 mocks / 1 assertion => ratio 3
  const SRC = `it('three mocks', () => { vi.fn(); vi.fn(); vi.fn(); expect(1).toBe(1) })`

  // real tmp tree: only w-r0-4e, whose subject is main() over real `git ls-files`
  const makeRoot = (config: unknown): string => {
    const root = mkdtempSync(join(tmpdir(), 'tpc-'))
    mkdirSync(join(root, 'docs/testing'), { recursive: true })
    mkdirSync(join(root, 'packages/a/src'), { recursive: true })
    writeFileSync(join(root, POLICY_REL), JSON.stringify(config))
    writeFileSync(join(root, TEST_REL), SRC)
    return root
  }
  // in-memory root for every case whose subject is not real git / the checked-in source
  const ROOT = '/r'
  const POLICY = `${ROOT}/${POLICY_REL}`
  const memRoot = (config: unknown) =>
    new InMemoryFileSystemService(
      { [POLICY]: JSON.stringify(config), [`${ROOT}/${TEST_REL}`]: SRC },
      '/',
      '/',
    )
  const rec = (mocks: number, assertions: number, skipped = false): inv.TestRecord => ({
    ...inv.parseTests(TEST_REL, SRC)[0],
    mocks,
    assertions,
    skipped,
  })
  const u4 = (ratio: number, r: inv.TestRecord): string[] =>
    api.gateViolations([r], api.loadPolicy(POLICY, memRoot({ maxMockAssertionRatio: ratio }))).U4

  describe('policy config on the audit path (r0-4)', () => {
    it('w-r0-4d buildInventory(root) reads <root>/docs/testing/test-policy.config.json: U4 flips with the threshold', () => {
      const lo = inv.buildInventory(ROOT, [TEST_REL], memRoot({ maxMockAssertionRatio: 1 }))
      const hi = inv.buildInventory(ROOT, [TEST_REL], memRoot({ maxMockAssertionRatio: 5 }))
      expect((lo.gates as { U4?: string[] }).U4).toEqual([lo.tests[0].test_id])
      expect((hi.gates as { U4?: string[] }).U4).toEqual([])
    })
    it('w-r0-4e main(root) writes test-audit/inventory.json whose U4 follows the root config', () => {
      const run = (ratio: number): { U4?: string[] } => {
        const root = makeRoot({ maxMockAssertionRatio: ratio })
        execFileSync('git', ['init', '-q'], { cwd: root })
        execFileSync('git', ['add', '-A'], { cwd: root })
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
        try {
          inv.main(root)
        } finally {
          log.mockRestore()
        }
        return JSON.parse(readFileSync(join(root, 'test-audit/inventory.json'))).gates
      }
      expect(run(1).U4).toHaveLength(1)
      expect(run(5).U4).toEqual([])
    })
    it('w-r0-4f no mocks never violates U4 (assertions 3 and 0), even at ratio 0', () => {
      expect(typeof api.loadPolicy).toBe('function')
      expect(u4(0, rec(0, 3))).toEqual([])
      expect(u4(0, rec(0, 0))).toEqual([])
    })
    it('w-r0-4g loadPolicy throws on a missing file and on a non-numeric ratio', () => {
      expect(typeof api.loadPolicy).toBe('function')
      expect(() => api.loadPolicy(`${ROOT}/absent.json`, memRoot({}))).toThrow(Error)
      expect(() => api.loadPolicy(POLICY, memRoot({ maxMockAssertionRatio: '2' }))).toThrow(Error)
      expect(() => api.loadPolicy(POLICY, memRoot({}))).toThrow(Error)
    })
    it('w-r0-4i U4 ignores skip: skipped mocks>assertions is U4, not G1; unskipped zero-assertion mocks are both', () => {
      const p = api.loadPolicy(POLICY, memRoot({ maxMockAssertionRatio: 2 }))
      const skipped = rec(3, 0, true)
      const live = rec(3, 0)
      const g = api.gateViolations([skipped, live], p)
      expect(g.U4).toEqual([skipped.test_id, live.test_id].sort())
      expect(g.G1).toEqual([live.test_id])
    })
    it('w-r0-4h the consumer module names the same config file the doc names', () => {
      const src = readFileSync(join(__dirname, 'inventory.ts'))
      expect(src).toContain('test-policy.config.json')
    })
  })
})

describe('inventory.policy.controls', () => {
  describe('policy config controls (already correct)', () => {
    it('c-r0-4a committed config declares a numeric maxMockAssertionRatio', () => {
      const file = join(__dirname, '../../../../docs/testing/test-policy.config.json')
      expect(typeof JSON.parse(readFileSync(file, 'utf8')).maxMockAssertionRatio).toBe('number')
    })
    it('c-r0-4b TESTING_POLICY.md names test-policy.config.json as the single source', () => {
      const doc = join(__dirname, '../../../../docs/testing/TESTING_POLICY.md')
      expect(readFileSync(doc, 'utf8')).toContain('test-policy.config.json')
    })
  })
})

describe('inventory.policy', () => {
  type Api = {
    loadPolicy: (file: string, fs: InMemoryFileSystemService) => { maxMockAssertionRatio: number }
    gateViolations: (r: inv.TestRecord[], p: unknown) => { U4: string[] }
  }
  const api = inv as unknown as Api

  const FILE = '/test-policy.config.json'
  const cfg = (ratio: number) =>
    new InMemoryFileSystemService(
      { [FILE]: JSON.stringify({ maxMockAssertionRatio: ratio }) },
      '/',
      '/',
    )
  const rec = (mocks: number, assertions: number): inv.TestRecord => ({
    ...inv.parseTests('packages/a/src/x.test.ts', `it('t', () => { expect(1).toBe(1) })`)[0],
    mocks,
    assertions,
  })
  const u4 = (ratio: number, r: inv.TestRecord): string[] =>
    api.gateViolations([r], api.loadPolicy(FILE, cfg(ratio))).U4

  describe('policy config consumer (r0-4)', () => {
    it('w-r0-4a changing maxMockAssertionRatio in the config changes the gate result', () => {
      const r = rec(3, 1)
      expect(u4(1, r)).toEqual([r.test_id])
      expect(u4(5, r)).toEqual([])
    })
    it('w-r0-4b loadPolicy returns the value from the given file', () => {
      expect(api.loadPolicy(FILE, cfg(7)).maxMockAssertionRatio).toBe(7)
    })
    it('w-r0-4c boundary: equal passes, above fails, mocks without assertions fail', () => {
      expect(u4(2, rec(2, 1))).toEqual([])
      const above = rec(3, 1)
      expect(u4(2, above)).toEqual([above.test_id])
      const none = rec(1, 0)
      expect(u4(2, none)).toEqual([none.test_id])
    })
  })
})

describe('inventory.remediation', () => {
  const F = 'packages/a/src/x.test.ts'
  const SKIP = 'skip'
  const ONLY = 'only'

  const one = (src: string) => {
    const r = parseTests(F, src)
    return { r, g: gateViolations(r) }
  }

  describe('r0-1 trailing timeout argument', () => {
    it('w-r0-1a counts expects when a numeric timeout trails the callback', () => {
      const { r, g } = one(`it('x', () => { expect(1).toBe(1) }, 10_000)`)
      expect(r[0].assertions).toBe(1)
      expect(g.G1).toEqual([])
    })
    it('w-r0-1b counts every expect of an async test with timeout', () => {
      const { r, g } = one(
        `it('g2-w1', async () => { expect(a).toBe(1); expect(b).toBe(2); expect(c).toBe(3) }, 60_000)`,
      )
      expect(r[0].assertions).toBe(3)
      expect(g.G1).toEqual([])
    })
    it('w-r0-1c counts expect.hasAssertions as an assertion signal', () => {
      const { r, g } = one(`it('x', async () => { expect.hasAssertions(); await run() })`)
      expect(r[0].assertions).toBeGreaterThanOrEqual(1)
      expect(g.G1).toEqual([])
    })
    it('w-r0-1d counts expect.assertions as an assertion signal', () => {
      const { r } = one(`it('x', () => { expect.assertions(1); run() })`)
      expect(r[0].assertions).toBeGreaterThanOrEqual(1)
    })
  })

  describe('r0-2 skip/only propagation', () => {
    it('w-r0-2a describe skip makes children skipped and G2, not G1', () => {
      const { r, g } = one(`describe.${SKIP}('s', () => { it('i', () => { expect(1).toBe(1) }) })`)
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
      expect(g.G1).toEqual([])
    })
    it('w-r0-2b describe only makes children focused and G2', () => {
      const { r, g } = one(`describe.${ONLY}('s', () => { it('i', () => { expect(1).toBe(1) }) })`)
      expect(r[0].focused).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('w-r0-2c describe skipIf makes children skipped and G2', () => {
      const { r, g } = one(
        `describe.skipIf(cond)('s', () => { it('i', () => { expect(1).toBe(1) }) })`,
      )
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('w-r0-2d it skipIf is flagged skipped and G2', () => {
      const { r, g } = one(`it.skipIf(cond)('i', () => { expect(1).toBe(1) })`)
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('w-r0-2e it runIf is flagged skipped and G2', () => {
      const { r, g } = one(`it.runIf(cond)('i', () => { expect(1).toBe(1) })`)
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('w-r0-2f nested skip propagates through an inner describe', () => {
      const { r } = one(
        `describe.${SKIP}('a', () => { describe('b', () => { it('i', () => { expect(1).toBe(1) }) }) })`,
      )
      expect(r[0].skipped).toBe(true)
    })
  })

  describe('r0-3 tagged templates and test.describe', () => {
    it('w-r0-3a tagged it.each yields one parametrized record', () => {
      const { r } = one("it.each`a|b\n${1}|${2}`('tagged', ({a}) => { expect(a).toBe(1) })")
      expect(r).toHaveLength(1)
      expect(r[0].parametrized).toBe(true)
      expect(r[0].assertions).toBe(1)
    })
    it('w-r0-3b test.describe contributes the suite path to ids', () => {
      const { r } = one(`test.describe('suite', () => { test('t', () => { expect(1).toBe(1) }) })`)
      expect(r).toHaveLength(1)
      expect(r[0].test_id).toBe(`${F}::suite > t`)
    })
    it('w-r0-3c interaction: test.describe skip propagates to children', () => {
      const { r } = one(
        `test.describe.${SKIP}('suite', () => { test('t', () => { expect(1).toBe(1) }) })`,
      )
      expect(r).toHaveLength(1)
      expect(r[0].test_id).toBe(`${F}::suite > t`)
      expect(r[0].skipped).toBe(true)
    })
    it('w-r0-3d interaction: tagged it.each with trailing timeout counts expects', () => {
      const { r, g } = one("it.each`a\n${1}`('t', ({a}) => { expect(a).toBe(1) }, 5000)")
      expect(r).toHaveLength(1)
      expect(r[0].assertions).toBe(1)
      expect(g.G1).toEqual([])
    })
  })

  describe('r0-1 callback position classes', () => {
    it('w-r0-1f function-expression callback with trailing timeout counted', () => {
      const { r } = one(`it('x', function () { expect(1).toBe(1) }, 10_000)`)
      expect(r[0].assertions).toBe(1)
    })
  })

  describe('r0-2 more skip/only classes', () => {
    it('w-r0-2g describe runIf makes children skipped and G2', () => {
      const { r, g } = one(
        `describe.runIf(cond)('s', () => { it('i', () => { expect(1).toBe(1) }) })`,
      )
      expect(r[0].skipped).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
    it('w-r0-2h it skip inside describe only is skipped and focused, G2', () => {
      const { r, g } = one(
        `describe.${ONLY}('s', () => { it.${SKIP}('i', () => { expect(1).toBe(1) }) })`,
      )
      expect(r[0].skipped).toBe(true)
      expect(r[0].focused).toBe(true)
      expect(g.G2).toEqual([r[0].test_id])
    })
  })

  describe('r0-3 more test.describe forms and buildInventory', () => {
    it('w-r0-3e test.describe.serial contributes the suite path', () => {
      const { r } = one(
        `test.describe.serial('suite', () => { test('t', () => { expect(1).toBe(1) }) })`,
      )
      expect(r).toHaveLength(1)
      expect(r[0].test_id).toBe(`${F}::suite > t`)
    })
    it('w-r0-3f buildInventory reconciles tagged each + timeout + describe skip', () => {
      const fs = new InMemoryFileSystemService(
        {
          '/r/p/a.test.ts': `describe.${SKIP}('s', () => {\n  it.each\`a\n\${1}\`('t', ({ a }) => { expect(a).toBe(1) }, 5000)\n})\n`,
        },
        '/',
        '/',
      )
      const inv = buildInventory('/r', ['p/a.test.ts'], fs)
      expect(inv.total).toBe(1)
      expect(inv.gates.G1).toEqual([])
      expect(inv.gates.G2).toHaveLength(1)
    })
  })
})
