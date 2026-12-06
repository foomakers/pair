import { describe, it, expect } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import {
  collectEvalFiles,
  evalsForChangedSkills,
  parseSuite,
  summarize,
  writeSuite,
} from './skill-evals'

const trig = (extra = '') => `
skill: classify
cases:
  - id: t
    kind: trigger
    prompt: hello
    graders:
      - { type: regex, pattern: 'x' }
${extra}
  - id: n
    kind: non-trigger
    prompt: bye
    graders:
      - { type: llm, criteria: ok }
`

describe('parseSuite (#792 AC-3: graders, trigger / non-trigger cases)', () => {
  it('accepts a suite with a trigger and a non-trigger case, default 3 runs', () => {
    const suite = parseSuite(trig(), 'f')
    expect(suite.cases.map(c => [c.id, c.runs])).toEqual([
      ['t', 3],
      ['n', 3],
    ])
  })

  it.each([
    [
      'missing non-trigger case',
      'skill: s\ncases:\n  - {id: a, kind: trigger, prompt: p, graders: [{type: regex, pattern: x}]}',
      /non-trigger/,
    ],
    [
      'single run',
      trig().replace('prompt: hello', 'prompt: hello\n    runs: 1'),
      /runs must be >= 3/,
    ],
    [
      'only tool_used grader',
      'skill: s\ncases:\n  - {id: a, kind: trigger, prompt: p, graders: [{type: tool_used, tool: Skill}]}',
      /outcome grader/,
    ],
    [
      'llm before deterministic',
      trig().replace(
        "{ type: regex, pattern: 'x' }",
        "{ type: llm, criteria: a }\n      - { type: regex, pattern: 'x' }",
      ),
      /precede llm/,
    ],
  ])('rejects %s', (_label, source, message) => {
    expect(() => parseSuite(source, 'f')).toThrow(message)
  })
})

describe('writeSuite', () => {
  it('lays a case out as prompt.md + ordered graders, adding the routing grader', async () => {
    const fs = new InMemoryFileSystemService({}, '/', '/')
    await writeSuite(fs, parseSuite(trig(), 'f'), 'classify', '/out')

    expect(await fs.readFile('/out/evals/classify--t/prompt.md')).toContain('hello')
    expect(await fs.readFile('/out/evals/classify--t/graders/01-regex.md')).toContain('type: regex')
    const fired = await fs.readFile('/out/evals/classify--t/graders/02-tool_used.md')
    expect(fired).toContain('min: 1')
    const silent = await fs.readFile('/out/evals/classify--n/graders/02-tool_used.md')
    expect(silent).toContain('max: 0')
  })
})

describe('collectEvalFiles (ADR-041 placement)', () => {
  it('separates evals inside a skill folder from misplaced ones', async () => {
    const fs = new InMemoryFileSystemService(
      {
        '/s/capability/classify/classify.eval.yaml': '',
        '/s/next/next.eval.yaml': '',
        '/s/capability/stray.eval.yaml': '',
        '/s/root.eval.yaml': '',
        '/s/capability/classify/SKILL.md': '',
      },
      '/',
      '/',
    )
    const { placed, misplaced } = await collectEvalFiles(fs, '/s')

    expect(placed).toEqual(['/s/capability/classify/classify.eval.yaml', '/s/next/next.eval.yaml'])
    expect(misplaced).toEqual(['/s/capability/stray.eval.yaml', '/s/root.eval.yaml'])
  })

  it('selects only suites whose canonical skill folders changed (#804)', () => {
    const classify = '/s/capability/classify/classify.eval.yaml'
    const next = '/s/next/next.eval.yaml'
    const review = '/s/process/review/review.eval.yaml'
    expect(
      evalsForChangedSkills(
        [classify, next, review],
        [
          '/s/capability/classify/scripts/new.mjs',
          '/s/next/SKILL.md',
          '/s/process/reviewer/SKILL.md',
        ],
      ),
    ).toEqual([classify, next])
  })

  it('selects no suites for changes outside their skill folders (#804)', () => {
    expect(
      evalsForChangedSkills(
        ['/s/next/next.eval.yaml'],
        ['/project/.claude/skills/pair-next/SKILL.md'],
      ),
    ).toEqual([])
  })
})

describe('summarize', () => {
  it('reads pass rate, cost, duration and baseline delta from the plugin eval JSON', () => {
    const s = summarize({
      costUsd: 1.5,
      durationSeconds: 90,
      aggregates: { casesTotal: 4, casesPassed: 3, meanDelta: 0.25 },
    })
    expect(s).toEqual({
      cases: 4,
      passed: 3,
      passRate: 0.75,
      costUsd: 1.5,
      durationSec: 90,
      meanDelta: 0.25,
    })
  })
})
