import { execFileSync, spawnSync } from 'child_process'
import { fileSystemService } from '@pair/content-ops'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect } from 'vitest'
import { recordRun, compact, type Run, type RunTest } from './baseline'
import {
  NODE_TEST_SUITES,
  runNodeTest,
  PLAYWRIGHT_SUITES,
  parseJunit,
  rowsToTests,
  suiteTypeOf,
  summarize,
} from './suites'

const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = fileSystemService

const xml = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
\t<testsuite name="outer" time="0.5" disabled="0" errors="0" tests="2" failures="1" skipped="0" hostname="h">
\t\t<testcase name="a &amp; b" time="0.25" classname="test" file="/r/qa/x.test.mjs"/>
\t\t<testcase name="boom" time="0.1" classname="test" file="/r/qa/x.test.mjs">
\t\t\t<failure type="testCodeFailure" message="no">stack</failure>
\t\t</testcase>
\t</testsuite>
\t<testcase name="top" time="0.002" classname="test" file="/r/qa/y.test.mjs"/>
\t<testcase name="later" time="0.003" classname="test" file="/r/qa/y.test.mjs"><skipped type="skipped" message="todo"/></testcase>
\t<testcase name="top" time="0.004" classname="test" file="/r/qa/y.test.mjs"/>
</testsuites>`

describe('parseJunit (node:test reporter)', () => {
  it('maps testcases to inventory ids with status and ms, nesting suites, numbering repeats', () => {
    expect(parseJunit('/r', xml)).toEqual({
      'qa/x.test.mjs::outer > a & b': { status: 'passed', duration: 250 },
      'qa/x.test.mjs::outer > boom': { status: 'failed', duration: 100 },
      'qa/y.test.mjs::top': { status: 'passed', duration: 2 },
      'qa/y.test.mjs::later': { status: 'skipped', duration: 3 },
      'qa/y.test.mjs::top#2': { status: 'passed', duration: 4 },
    })
  })
  it('an empty report is an empty run, not an error', () => {
    expect(parseJunit('/r', '<testsuites></testsuites>')).toEqual({})
  })
})

describe('rowsToTests (Playwright rows → run tests)', () => {
  it('keys `file::name`, numbers repeats, keeps status and ms', () => {
    const row = (name: string, status: 'passed' | 'flaky', ms: number) => ({
      target: 't',
      file: 'apps/website/e2e/a.ts',
      name,
      status,
      ms,
    })
    expect(rowsToTests([row('x', 'passed', 5), row('x', 'flaky', 7)])).toEqual({
      'apps/website/e2e/a.ts::x': { status: 'passed', duration: 5 },
      'apps/website/e2e/a.ts::x#2': { status: 'flaky', duration: 7 },
    })
  })
})

describe('suites', () => {
  it('node:test suites cover the three dirs the vitest tool did not', () => {
    expect(NODE_TEST_SUITES.map(s => s.name)).toEqual(['.claude/workflows', 'scripts', 'qa'])
  })
  it('playwright suites are the gate targets, keyed by package name', () => {
    expect(PLAYWRIGHT_SUITES).toEqual([
      'playwright:brand-ct',
      'playwright:website-ct',
      'playwright:website-e2e',
    ])
  })
  it.each([
    ['.claude/workflows', 'node:test'],
    ['scripts', 'node:test'],
    ['qa', 'node:test'],
    ['playwright:website-e2e', 'playwright'],
    ['playwright:brand-ct', 'playwright'],
    ['packages/dev-tools', 'vitest'],
  ])('suite type of package %s is %s', (pkg, type) => {
    expect(suiteTypeOf(pkg)).toBe(type)
  })
})

describe('summarize', () => {
  const run = (seed: number, ms: number, d: number) => ({
    seed,
    wall_ms: ms,
    tests: {
      'apps/a/unit.test.ts::t': { status: 'passed', duration: d },
      'apps/a/e2e/b.e2e.test.ts::t': { status: 'passed', duration: d * 10 },
      'apps/a/integration/c.test.ts::t': { status: 'passed', duration: d * 2 },
    },
  })
  const base = compact(
    {
      'apps/a': [run(1, 100, 1), run(2, 120, 3), run(3, 110, 2)],
      qa: [
        { seed: 1, wall_ms: 7, tests: { 'qa/z.test.mjs::t': { status: 'passed', duration: 4 } } },
        { seed: 2, wall_ms: 9, tests: { 'qa/z.test.mjs::t': { status: 'passed', duration: 6 } } },
        { seed: 3, wall_ms: 8, tests: { 'qa/z.test.mjs::t': { status: 'passed', duration: 5 } } },
      ],
    },
    'rev',
  )
  it('per package: wall median; per file: sum of test medians; per type: vitest split by level', () => {
    const s = summarize(base)
    expect(s.total_ms).toBe(110 + 8)
    expect(s.packages).toEqual({ 'apps/a': 110, qa: 8 })
    expect(s.files['apps/a/e2e/b.e2e.test.ts']).toBe(20)
    expect(s.files['qa/z.test.mjs']).toBe(5)
    expect(s.types).toEqual({
      unit: 2,
      integration: 4,
      e2e: 20,
      'node:test': 5,
    })
  })
})

const qaRepo = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'suites-'))
  mkdirSync(join(root, 'qa'))
  writeFileSync(
    join(root, 'qa', 'a.test.mjs'),
    "import { test, describe } from 'node:test'\nimport assert from 'node:assert'\n" +
      "describe('d', () => { test('ok', () => {}); test('bad', () => assert.fail('x')) })\n",
  )
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  return root
}

describe('runNodeTest (real node:test, real git)', () => {
  it('runs the tracked test files of a dir and reduces the junit to a run', () => {
    const root = qaRepo()
    try {
      const run = runNodeTest(root, { name: 'qa', cwd: '.', dir: 'qa' }, 7)
      expect(run.seed).toBe(7)
      expect(run.wall_ms).toBeGreaterThan(0)
      expect(Object.entries(run.tests).map(([id, t]) => [id, t.status])).toEqual([
        ['qa/a.test.mjs::d > ok', 'passed'],
        ['qa/a.test.mjs::d > bad', 'failed'],
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('recordRun on a fresh root creates the raw store (no vitest package ran first)', () => {
    const root = qaRepo()
    try {
      recordRun(root, 'qa', 101, false)
      const raw = JSON.parse(readFileSync(join(root, 'test-audit', '.tmp', 'raw.json')))
      expect(Object.keys(raw.packages.qa[0].tests)).toHaveLength(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('suites-junit', () => {
  /**
   * r0-1: parseJunit vs the REAL node:test junit producer. node escapes `&`, `<` and `"` in attribute
   * values (`"` twice: `&amp;quot;`) and never `>`; a `>` in a test or describe name must not end the tag.
   * Every case runs real node and real git; titles are generated, never hand-written XML.
   */

  const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } =
    fileSystemService

  const QA = { name: 'qa', cwd: '.', dir: 'qa' }
  const SLOW = 'await new Promise(r => setTimeout(r, 30))'
  const MIN_MS = 20

  // node < 24 omits the testcase `file` attribute: attribute per file, one run each
  const junitRun = (
    root: string,
    names: string[],
  ): { xml: string; tests: Record<string, RunTest> } => {
    const out = join(root, 'junit.xml')
    const run = (files: string[]): string => {
      spawnSync(
        'node',
        ['--test', '--test-reporter=junit', `--test-reporter-destination=${out}`, ...files],
        {
          cwd: root,
          stdio: 'ignore',
        },
      )
      return readFileSync(out)
    }
    const xml = run(names)
    if (/classname="[^"]*" file="/.test(xml))
      return { xml, tests: parseJunit(realpathSync(root), xml) }
    const xmls = names.map(n => run([n]))
    const tests = Object.assign({}, ...xmls.map((x, i) => parseJunit(root, x, names[i])))
    expect(Object.keys(tests).some(id => id.startsWith('..'))).toBe(false)
    return { xml: xmls.join(''), tests }
  }

  const tc = (title: string, opts = ''): string =>
    `test(${JSON.stringify(title)}, ${opts}async () => { ${SLOW} })`
  const suite = (title: string, ...body: string[]): string =>
    `describe(${JSON.stringify(title)}, () => { ${body.join('; ')} })`
  const file = (...body: string[]): string =>
    `import { test, describe } from 'node:test'\nimport assert from 'node:assert'\n${body.join('\n')}\n`

  const repoOf = (files: Record<string, string>, prefix = 'suites-junit-'): string => {
    const root = mkdtempSync(join(tmpdir(), prefix))
    mkdirSync(join(root, 'qa'))
    for (const [name, body] of Object.entries(files)) writeFileSync(join(root, 'qa', name), body)
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', '.'], { cwd: root })
    return root
  }

  const withRepo = <T>(files: Record<string, string>, fn: (root: string) => T): T => {
    const root = repoOf(files)
    try {
      return fn(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  const runOf = (files: Record<string, string>): Run =>
    withRepo(files, root => runNodeTest(root, QA, 1))

  const ids = (run: Run): string[] => Object.keys(run.tests)

  describe('r0-1 parseJunit on the real node:test producer', () => {
    it('r0-1-gt-test: a ">" in a test name keeps id, file and duration (a > b, x => y, a -> b)', () => {
      const run = runOf({
        'a.test.mjs': file(suite('d', tc('a > b'), tc('x => y'), tc('a -> b'))),
      })
      expect(ids(run)).toEqual([
        'qa/a.test.mjs::d > a > b',
        'qa/a.test.mjs::d > x => y',
        'qa/a.test.mjs::d > a -> b',
      ])
      for (const t of Object.values(run.tests)) {
        expect(t.status).toBe('passed')
        expect(t.duration).toBeGreaterThanOrEqual(MIN_MS)
      }
    })

    it('r0-1-gt-describe: a ">" in a describe name keeps the nested id, file and duration', () => {
      const run = runOf({ 'a.test.mjs': file(suite('s > t', tc('x'), suite('u => v', tc('y')))) })
      expect(ids(run)).toEqual(['qa/a.test.mjs::s > t > x', 'qa/a.test.mjs::s > t > u => v > y'])
      for (const t of Object.values(run.tests)) expect(t.duration).toBeGreaterThanOrEqual(MIN_MS)
    })

    it('r0-1-quote: a \'"\' in a test or describe name decodes to the literal quote (no "&quot;")', () => {
      const run = runOf({ 'a.test.mjs': file(suite('q "z"', tc('say "hi"')), tc('top "q"')) })
      expect(ids(run)).toEqual(['qa/a.test.mjs::q "z" > say "hi"', 'qa/a.test.mjs::top "q"'])
      expect(ids(run).join('\n')).not.toContain('&quot;')
    })

    it('r0-1-boundary: a name ending in ">" or holding "/>" and ">" next to a quote keeps its id', () => {
      const run = runOf({
        'a.test.mjs': file(tc('ends >'), tc('self /> close'), tc('q "> mix >"'), tc('>')),
      })
      expect(ids(run)).toEqual([
        'qa/a.test.mjs::ends >',
        'qa/a.test.mjs::self /> close',
        'qa/a.test.mjs::q "> mix >"',
        'qa/a.test.mjs::>',
      ])
      for (const t of Object.values(run.tests)) expect(t.duration).toBeGreaterThanOrEqual(MIN_MS)
    })

    it('r0-1-failure-attr: a "/>" or ">" in a failure message keeps a failed test "failed"', () => {
      const run = runOf({
        'a.test.mjs': file(
          'test("plain name", () => assert.fail("<div /> rendered"))',
          'test("m > n", () => assert.fail("a => b"))',
        ),
      })
      expect(Object.entries(run.tests).map(([id, t]) => [id, t.status])).toEqual([
        ['qa/a.test.mjs::plain name', 'failed'],
        ['qa/a.test.mjs::m > n', 'failed'],
      ])
    })

    it('r0-1-describe-selfclose: a "/>" in a describe name keeps its prefix and its parent', () => {
      const run = runOf({
        'a.test.mjs': file(suite('outer', suite('a /> b', tc('t')), tc('after'))),
      })
      expect(ids(run)).toEqual([
        'qa/a.test.mjs::outer > a /> b > t',
        'qa/a.test.mjs::outer > after',
      ])
      for (const t of Object.values(run.tests)) expect(t.duration).toBeGreaterThanOrEqual(MIN_MS)
    })

    it('r0-1-file-attr: a ">" in the root directory name keeps the per-file key', () => {
      const root = repoOf({ 'a.test.mjs': file(tc('plain')) }, 'x->y-')
      try {
        const run = runNodeTest(root, QA, 1)
        expect(ids(run)).toEqual(['qa/a.test.mjs::plain'])
        expect(Object.values(run.tests)[0]!.duration).toBeGreaterThanOrEqual(MIN_MS)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })

    it('r0-1-status: failed (child element) and skipped tests with ">" keep status and id', () => {
      const run = runOf({
        'a.test.mjs': file(
          suite(
            'd > e',
            'test("f > g", () => assert.fail("x"))',
            'test("s > k", { skip: true }, () => {})',
          ),
        ),
      })
      expect(Object.entries(run.tests).map(([id, t]) => [id, t.status])).toEqual([
        ['qa/a.test.mjs::d > e > f > g', 'failed'],
        ['qa/a.test.mjs::d > e > s > k', 'skipped'],
      ])
    })

    it('r0-1-repeat: repeated ">" names are numbered #n per file, not collapsed', () => {
      const run = runOf({ 'a.test.mjs': file(tc('r > s'), tc('r > s'), tc('r > s')) })
      expect(ids(run)).toEqual([
        'qa/a.test.mjs::r > s',
        'qa/a.test.mjs::r > s#2',
        'qa/a.test.mjs::r > s#3',
      ])
    })

    it('r0-1-oracle: id count = testcase count, summed ms = junit time sum, no garbage keys', () => {
      const files = {
        'a.test.mjs': file(suite('d > e', tc('a > b'), tc('x => y'), tc('say "hi"')), tc('t > u')),
        'b.test.mjs': file(tc('plain'), suite('s "q" > r', tc('k -> l'), tc('m & <n'))),
      }
      withRepo(files, root => {
        const names = ['a.test.mjs', 'b.test.mjs'].map(f => join('qa', f))
        const { xml, tests } = junitRun(root, names)
        const times = [...xml.matchAll(/<testcase [^\n]*? time="([\d.]+)" classname=/g)].map(
          m => m[1]!,
        )
        expect(times).toHaveLength(7)
        expect(Object.keys(tests)).toHaveLength(times.length)
        const sum = Object.values(tests).reduce((a, t) => a + t.duration, 0)
        expect(sum).toBe(times.reduce((a, t) => a + Math.round(Number(t) * 1000), 0))
        for (const id of Object.keys(tests)) {
          expect(id.startsWith('..')).toBe(false)
          expect(id.endsWith('::')).toBe(false)
          expect(id).toMatch(/^qa\/[ab]\.test\.mjs::./)
        }
        expect(tests['qa/a.test.mjs::d > e > a > b']?.duration).toBeGreaterThanOrEqual(MIN_MS)
      })
    })

    it('r0-1-consumer: recordRun → compact → summarize ranks the real file, with no garbage file key', () => {
      const root = repoOf({
        'a.test.mjs': file(suite('d > e', tc('a > b'), tc('x => y'))),
        'b.test.mjs': file(tc('plain')),
      })
      try {
        for (const seed of [101, 102, 103]) recordRun(root, 'qa', seed, false)
        const raw = JSON.parse(readFileSync(join(root, 'test-audit', '.tmp', 'raw.json')))
        const s = summarize(compact(raw.packages, 'rev'))
        expect(Object.keys(s.files).sort()).toEqual(['qa/a.test.mjs', 'qa/b.test.mjs'])
        expect(s.files['qa/a.test.mjs']).toBeGreaterThanOrEqual(2 * MIN_MS)
        expect(s.types['node:test']).toBeGreaterThanOrEqual(3 * MIN_MS)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })
})

describe('suites-junit-attr', () => {
  /**
   * r1-1: parseJunit attribute lookup vs the REAL node:test junit producer. node writes `name` first,
   * `file` last, escapes only `&` `<` `"` and leaves `=` raw, so a quoted value ending in whitespace +
   * `file=` / `time=` must stay one value and never be read as that attribute. Every case runs real
   * node and real git; titles are generated, never hand-written XML.
   */

  const { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } =
    fileSystemService

  const QA = { name: 'qa', cwd: '.', dir: 'qa' }
  const SLOW = 'await new Promise(r => setTimeout(r, 30))'
  const MIN_MS = 20

  // node < 24 omits the testcase `file` attribute: attribute per file, one run each
  const junitRun = (
    root: string,
    names: string[],
  ): { xml: string; tests: Record<string, RunTest> } => {
    const out = join(root, 'junit.xml')
    const run = (files: string[]): string => {
      spawnSync(
        'node',
        ['--test', '--test-reporter=junit', `--test-reporter-destination=${out}`, ...files],
        {
          cwd: root,
          stdio: 'ignore',
        },
      )
      return readFileSync(out)
    }
    const xml = run(names)
    if (/classname="[^"]*" file="/.test(xml))
      return { xml, tests: parseJunit(realpathSync(root), xml) }
    const xmls = names.map(n => run([n]))
    const tests = Object.assign({}, ...xmls.map((x, i) => parseJunit(root, x, names[i])))
    expect(Object.keys(tests).some(id => id.startsWith('..'))).toBe(false)
    return { xml: xmls.join(''), tests }
  }

  const tc = (title: string, body = ''): string =>
    `test(${JSON.stringify(title)}, async () => { ${SLOW}; ${body} })`
  const suite = (title: string, ...body: string[]): string =>
    `describe(${JSON.stringify(title)}, () => { ${body.join('; ')} })`
  const file = (...body: string[]): string =>
    `import { test, describe } from 'node:test'\nimport assert from 'node:assert'\n${body.join('\n')}\n`

  const withRepo = <T>(files: Record<string, string>, fn: (root: string) => T): T => {
    const root = mkdtempSync(join(tmpdir(), 'suites-junit-attr-'))
    try {
      mkdirSync(join(root, 'qa'))
      for (const [name, body] of Object.entries(files)) writeFileSync(join(root, 'qa', name), body)
      execFileSync('git', ['init', '-q'], { cwd: root })
      execFileSync('git', ['add', '.'], { cwd: root })
      return fn(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  const runOf = (files: Record<string, string>): Run =>
    withRepo(files, root => runNodeTest(root, QA, 1))

  const ids = (run: Run): string[] => Object.keys(run.tests)

  const expectTimed = (run: Run): void => {
    for (const t of Object.values(run.tests)) expect(t.duration).toBeGreaterThanOrEqual(MIN_MS)
  }

  describe('r1-1 parseJunit attributes on the real node:test producer', () => {
    it('r1-1-file-suffix: a test name ending in " file=" keeps its id and per-file key', () => {
      const run = runOf({
        'a.test.mjs': file(tc('plain')),
        'b.test.mjs': file(tc('reads from file=')),
      })
      expect(ids(run).sort()).toEqual(['qa/a.test.mjs::plain', 'qa/b.test.mjs::reads from file='])
      expectTimed(run)
    })

    it('r1-1-time-suffix: a test name ending in " time=" keeps its duration (no NaN)', () => {
      const run = runOf({ 'a.test.mjs': file(tc('parses with time='), tc('plain')) })
      expect(ids(run)).toEqual(['qa/a.test.mjs::parses with time=', 'qa/a.test.mjs::plain'])
      expectTimed(run)
    })

    it('r1-1-status: failed and skipped tests ending in " time=" / " file=" keep id, status, duration', () => {
      const run = runOf({
        'a.test.mjs': file(
          suite(
            'd',
            tc('fails time=', 'assert.fail("x")'),
            tc('fails file=', 'assert.fail("y")'),
            'test("skip file=", { skip: true }, () => {})',
          ),
        ),
      })
      expect(Object.entries(run.tests).map(([id, t]) => [id, t.status])).toEqual([
        ['qa/a.test.mjs::d > fails time=', 'failed'],
        ['qa/a.test.mjs::d > fails file=', 'failed'],
        ['qa/a.test.mjs::d > skip file=', 'skipped'],
      ])
      for (const t of Object.values(run.tests)) expect(Number.isFinite(t.duration)).toBe(true)
    })

    it('r1-1-interaction: ">", \'"\' and an attribute-name suffix in one name keep id and duration', () => {
      const run = runOf({
        'a.test.mjs': file(
          suite('d', tc('a > b time='), tc('say "q" file='), tc('k => v time='), tc('x > y file=')),
        ),
      })
      expect(ids(run)).toEqual([
        'qa/a.test.mjs::d > a > b time=',
        'qa/a.test.mjs::d > say "q" file=',
        'qa/a.test.mjs::d > k => v time=',
        'qa/a.test.mjs::d > x > y file=',
      ])
      expectTimed(run)
    })

    it('r1-1-repeat: repeated names ending in " file=" are numbered #n under the real file', () => {
      const run = runOf({ 'a.test.mjs': file(tc('dup file='), tc('dup file=')) })
      expect(ids(run)).toEqual(['qa/a.test.mjs::dup file=', 'qa/a.test.mjs::dup file=#2'])
      expectTimed(run)
    })

    it('r1-1-oracle: id count = testcase count, summed ms = junit time sum, no garbage key, no NaN', () => {
      const files = {
        'a.test.mjs': file(
          suite('d time=', tc('x file='), tc('y time='), tc('z name=')),
          tc('top file='),
        ),
        'b.test.mjs': file(tc('w time='), suite('s file= ', tc('v')), tc('u name=')),
      }
      withRepo(files, root => {
        const names = ['a.test.mjs', 'b.test.mjs'].map(f => join('qa', f))
        const { xml, tests } = junitRun(root, names)
        const cases = xml.match(/<testcase /g) ?? []
        const times = [...xml.matchAll(/ time="([\d.]+)" classname="/g)].map(m => m[1]!)
        expect(cases).toHaveLength(7)
        expect(times).toHaveLength(7)
        expect(Object.keys(tests)).toHaveLength(cases.length)
        const sum = Object.values(tests).reduce((a, t) => a + t.duration, 0)
        expect(sum).toBe(times.reduce((a, t) => a + Math.round(Number(t) * 1000), 0))
        for (const [id, t] of Object.entries(tests)) {
          expect(id.startsWith('..')).toBe(false)
          expect(id).toMatch(/^qa\/[ab]\.test\.mjs::./)
          expect(Number.isNaN(t.duration)).toBe(false)
        }
        expect(tests['qa/a.test.mjs::d time= > x file=']?.duration).toBeGreaterThanOrEqual(MIN_MS)
        expect(tests['qa/b.test.mjs::w time=']?.duration).toBeGreaterThanOrEqual(MIN_MS)
      })
    })

    it('r1-1-consumer: recordRun → compact → summarize ranks the real files, with no garbage file key', () => {
      const files = {
        'a.test.mjs': file(tc('reads from file='), tc('parses with time='), tc('plain')),
        'b.test.mjs': file(tc('b plain')),
      }
      withRepo(files, root => {
        for (const seed of [101, 102, 103]) recordRun(root, 'qa', seed, false)
        const raw = JSON.parse(readFileSync(join(root, 'test-audit', '.tmp', 'raw.json')))
        const s = summarize(compact(raw.packages, 'rev'))
        expect(Object.keys(s.files).sort()).toEqual(['qa/a.test.mjs', 'qa/b.test.mjs'])
        expect(s.files['qa/a.test.mjs']).toBeGreaterThanOrEqual(3 * MIN_MS)
        expect(s.types['node:test']).toBeGreaterThanOrEqual(4 * MIN_MS)
      })
    })
  })
})

describe('suites-junit-control', () => {
  /**
   * r0-1 controls: names node:test's junit reporter already escapes (`&`, `<`), leaves alone (`'`, `=`)
   * or holds entity-looking text (`&lt;`, `&amp;`, `&gt;`, escaped again by node) parse exactly today.
   * The decoder must stay the exact inverse of node's escaping. Real node, real git; stay green after the fix.
   */

  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = fileSystemService

  const SLOW = 'await new Promise(r => setTimeout(r, 30))'

  const expectIds = (names: string[]): void => {
    const root = mkdtempSync(join(tmpdir(), 'suites-junit-ctl-'))
    try {
      mkdirSync(join(root, 'qa'))
      const tests = names.map(n => `test(${JSON.stringify(n)}, async () => { ${SLOW} })`).join('\n')
      writeFileSync(
        join(root, 'qa', 'a.test.mjs'),
        `import { test, describe } from 'node:test'\ndescribe('d', () => {\n${tests}\n})\n`,
      )
      execFileSync('git', ['init', '-q'], { cwd: root })
      execFileSync('git', ['add', '.'], { cwd: root })
      const run = runNodeTest(root, { name: 'qa', cwd: '.', dir: 'qa' }, 1)
      expect(Object.keys(run.tests)).toEqual(names.map(n => `qa/a.test.mjs::d > ${n}`))
      for (const t of Object.values(run.tests)) expect(t.duration).toBeGreaterThanOrEqual(20)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  describe('r0-1 controls: escapes node already handles', () => {
    it('r0-1-control-escapes: "&", "<", "\'" and "=" in names keep id and duration', () => {
      expectIds(['a & b', 'x < y', "it's", 'k = v'])
    })

    it('r0-1-control-entities: entity-looking text in a name decodes back to the title', () => {
      expectIds(['esc &lt; and &amp; and &gt;'])
    })
  })
})

describe('suites-junit-attr-control', () => {
  /**
   * r1-1 controls: names that already parse today and must keep parsing after the attribute fix.
   * `name` is the first attribute of a testcase / testsuite tag, so a value ending in " name=" or
   * " classname=" is never read as another attribute; a describe name ending in " file=" / " time="
   * is never read for those (a testsuite's `file` and `time` are not consumed). A failing testcase tag
   * carries `failure="<raw message>"` AFTER `file=`, so a message ending " file=" / " time=" must not be
   * read as those attributes either. Real node, real git.
   */

  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = fileSystemService

  const SLOW = 'await new Promise(r => setTimeout(r, 30))'
  const tc = (title: string, body = ''): string =>
    `test(${JSON.stringify(title)}, async () => { ${SLOW}; ${body} })`
  const suite = (title: string, ...body: string[]): string =>
    `describe(${JSON.stringify(title)}, () => { ${body.join('; ')} })`

  const expectIds = (body: string[], expected: string[], status = 'passed'): void => {
    const root = mkdtempSync(join(tmpdir(), 'suites-junit-attr-ctl-'))
    try {
      mkdirSync(join(root, 'qa'))
      writeFileSync(
        join(root, 'qa', 'a.test.mjs'),
        `import { test, describe } from 'node:test'\nimport assert from 'node:assert'\n${body.join('\n')}\n`,
      )
      execFileSync('git', ['init', '-q'], { cwd: root })
      execFileSync('git', ['add', '.'], { cwd: root })
      const run = runNodeTest(root, { name: 'qa', cwd: '.', dir: 'qa' }, 1)
      expect(Object.keys(run.tests)).toEqual(expected.map(e => `qa/a.test.mjs::${e}`))
      for (const t of Object.values(run.tests)) {
        expect(t.status).toBe(status)
        expect(t.duration).toBeGreaterThanOrEqual(20)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  describe('r1-1 controls: attribute-name suffixes that already parse', () => {
    it('r1-1-control-name: test names ending in " name=" / " classname=" keep id and duration', () => {
      expectIds([tc('has name='), tc('has classname=')], ['has name=', 'has classname='])
    })

    it('r1-1-control-describe: describe names ending in " name=" / " file=" / " time=" keep the nested id', () => {
      expectIds(
        [suite('outer time=', suite('mid file=', tc('leaf name='), suite('end name=', tc('k'))))],
        ['outer time= > mid file= > leaf name=', 'outer time= > mid file= > end name= > k'],
      )
    })

    it('r1-1-control-trailing: failing tests whose failure= message ends " file=" / " time=" / " name=" keep id, status, duration', () => {
      expectIds(
        [
          suite(
            'd',
            tc('fails A', 'assert.fail("boom file=")'),
            tc('fails B', 'assert.fail("boom time=")'),
            tc('fails C', 'assert.fail("boom name=")'),
          ),
        ],
        ['d > fails A', 'd > fails B', 'd > fails C'],
        'failed',
      )
    })
  })
})
