import { describe, expect, it } from 'vitest'
import { parseSuite } from './skill-evals'
import { fileSystemService as fs } from '@pair/content-ops'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  codexArguments,
  codexPermissionArguments,
  codexResponse,
  deterministicGrade,
  evaluateCase,
  evaluateCodexCase,
  evaluateCodexSuite,
  judgeDecision,
  judgePrompt,
  prepareArms,
  plannedCodexCalls,
  summarizeCodexCases,
} from './codex-skill-evals'

const { mkdir, readFile, rm, symlink, writeFile } = fs
const mkdtemp = async (prefix: string) => fs.mkdtempSync(prefix)

describe('Codex skill evaluation', () => {
  it('plans the #924 resolve-conflicts suite without making model calls', async () => {
    const path = join(
      process.cwd(),
      'dataset/.skills/capability/resolve-conflicts/resolve-conflicts.eval.yaml',
    )
    const suite = parseSuite(await readFile(path), path)
    expect(suite.cases).toHaveLength(4)
    expect(suite.cases.reduce((total, testCase) => total + plannedCodexCalls(testCase), 0)).toBe(96)
  })

  it('copies knowledge to both arms and the skill only to the with-skill arm', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pair-eval-test-'))
    try {
      const knowledge = join(root, 'knowledge')
      const skill = join(root, 'source-skill')
      await mkdir(knowledge)
      await mkdir(skill)
      await writeFile(join(knowledge, 'context.md'), 'context')
      await writeFile(join(skill, 'SKILL.md'), 'skill')
      await writeFile(join(skill, 'source-skill.eval.yaml'), 'answers')
      const arms = await prepareArms(root, knowledge, skill)
      expect(await readFile(join(arms.with, '.pair/knowledge/context.md'))).toBe('context')
      expect(await readFile(join(arms.without, '.pair/knowledge/context.md'))).toBe('context')
      expect(await readFile(join(arms.with, '.agents/skills/source-skill/SKILL.md'))).toBe('skill')
      await expect(
        readFile(join(arms.with, '.agents/skills/source-skill/source-skill.eval.yaml')),
      ).rejects.toThrow()
      await expect(
        readFile(join(arms.without, '.agents/skills/source-skill/SKILL.md')),
      ).rejects.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a reused evaluation directory that could contaminate the baseline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pair-eval-reused-'))
    try {
      await mkdir(join(root, 'with'))
      await expect(
        prepareArms(root, join(root, 'missing-knowledge'), join(root, 'missing-skill')),
      ).rejects.toThrow(/exist/i)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(['knowledge', 'skill'])(
    'rejects a linked %s root before copying either fixture',
    async linked => {
      const root = await mkdtemp(join(tmpdir(), 'pair-eval-root-'))
      try {
        const sibling = join(root, 'sibling')
        await mkdir(sibling)
        await writeFile(join(sibling, 'secret'), 'private')
        await symlink(sibling, join(root, linked))
        const ordinary = join(root, linked === 'skill' ? 'knowledge' : 'skill')
        await mkdir(ordinary)
        await writeFile(join(ordinary, 'guide.md'), 'guide')
        await expect(
          prepareArms(root, join(root, 'knowledge'), join(root, 'skill')),
        ).rejects.toThrow(/symlink/i)
        expect(await fs.exists(join(root, 'with/.pair/knowledge'))).toBe(false)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  )

  it('rejects a skill symlink that could expose files outside the fixture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pair-eval-link-'))
    try {
      const knowledge = join(root, 'knowledge')
      const skill = join(root, 'skill')
      await mkdir(knowledge)
      await mkdir(skill)
      await symlink(join(knowledge, 'private'), join(skill, 'link'))
      await expect(prepareArms(root, knowledge, skill)).rejects.toThrow(/symlink/i)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
  it('selects Codex high and isolates the skill catalog for each invocation', () => {
    const args = codexArguments('/private/tmp/eval')
    expect(args).toContain('gpt-6.2-sol')
    expect(args).toContain('model_reasoning_effort=high')
    expect(args).toContain('skip_host_skill_discovery')
    expect(args).toContain('--no-read-memories')
    expect(args).toContain('--ephemeral')
    expect(args).toContain('--strict-config')
    expect(args).toContain('default_permissions="pair-eval"')
    expect(args).toContain('approval_policy="never"')
    expect(args.join(' ')).toContain('"/private/tmp"="none"')
    expect(args.join(' ')).toContain('"/private/tmp/eval"="read"')
    expect(args.at(-1)).toBe('-')
  })

  it('disables shell tools for a judge', () => {
    const args = codexArguments('/private/tmp/eval', true)
    expect(args).toContain('shell_tool')
    expect(args).toContain('unified_exec')
    expect(args.filter(arg => arg === '--disable')).toHaveLength(2)
  })

  it('rejects non-isolated roots rather than widening file access', () => {
    for (const root of [
      '/',
      '/Users',
      '/private/tmp',
      '/opt/homebrew',
      'relative',
      '/private/tmp/../../Users',
    ]) {
      expect(() => codexPermissionArguments(root)).toThrow(/root/i)
    }
  })
  describe('single-turn evidence', () => {
    const stream = (...events: unknown[]) => events.map(e => JSON.stringify(e)).join('\n')
    const started = { type: 'turn.started' }
    const answer = (text: unknown) => ({
      type: 'item.completed',
      item: { type: 'agent_message', phase: 'final_answer', text },
    })
    const final = answer('done')
    const completed = { type: 'turn.completed', usage: { input_tokens: 12, output_tokens: 3 } }

    it('reads the final answer and usage from a completed JSON event stream', () => {
      const events = stream(
        { type: 'thread.started' },
        started,
        {
          type: 'item.completed',
          item: { type: 'agent_message', phase: 'commentary', text: 'working' },
        },
        final,
        completed,
      )
      expect(codexResponse(events)).toEqual({ text: 'done', inputTokens: 12, outputTokens: 3 })
    })

    it.each([
      ['incomplete turn', stream(started)],
      ['stale usage', stream(final, completed, started, answer('next'))],
      ['failed last turn', stream(final, completed, started, { type: 'turn.failed' })],
      ['cross-turn answer', stream(final, started, completed)],
      ['multiple completions', stream(final, completed, completed)],
      ['multiple answers', stream(final, answer('next'), completed)],
      ['error before completion', stream(final, { type: 'error' }, completed)],
      ['blank answer', stream(answer('  '), completed)],
      ['non-string answer', stream(answer(42), completed)],
    ])('rejects %s', (_reason, events) => {
      expect(() => codexResponse(events)).toThrow(/incomplete|invalid|ambiguous/i)
    })

    it('rejects missing usage rather than recording zero tokens', () => {
      expect(() => codexResponse(stream(final, { ...completed, usage: {} }))).toThrow(/usage/i)
    })
  })

  it('accepts only a clear binary judge decision', () => {
    expect(judgeDecision('PASS')).toBe(true)
    expect(judgeDecision('FAIL')).toBe(false)
    expect(() => judgeDecision('PASS or FAIL')).toThrow(/judge/i)
  })

  it('treats judge criteria and response as data and requests a binary verdict', () => {
    const prompt = judgePrompt('answer', 'criterion')
    expect(prompt).toContain('PASS or FAIL')
    expect(prompt).toContain('"response":"answer"')
    expect(prompt).toContain('"criteria":"criterion"')
  })

  it('uses the configured regex flags', () => {
    expect(deterministicGrade({ type: 'regex', pattern: '^DONE$', flags: 'i' }, 'done')).toBe(true)
    expect(deterministicGrade({ type: 'regex', pattern: '^DONE$', flags: '' }, 'done')).toBe(false)
  })

  it('refuses unsupported tool evidence instead of treating it as passing', () => {
    expect(() =>
      deterministicGrade(
        { type: 'tool_used', tool: 'Skill', inputMatch: '', min: 1, max: 1 },
        'done',
      ),
    ).toThrow(/unsupported/i)
  })

  it('rejects unsupported graders before starting any paid samples', async () => {
    let samples = 0
    await expect(
      evaluateCase(
        {
          id: 'test',
          kind: 'behavior',
          prompt: 'p',
          runs: 3,
          graders: [{ type: 'file_exists', path: 'x' }],
        },
        async () => {
          samples++
          return 'ok'
        },
        async () => true,
      ),
    ).rejects.toThrow(/unsupported/i)
    expect(samples).toBe(0)
  })

  it('rejects malformed regex graders before starting any paid samples', async () => {
    let samples = 0
    await expect(
      evaluateCase(
        {
          id: 'bad-regex',
          kind: 'behavior',
          prompt: 'p',
          runs: 3,
          graders: [{ type: 'regex', pattern: '[', flags: '' }],
        },
        async () => {
          samples++
          return 'response'
        },
        async () => true,
      ),
    ).rejects.toThrow()
    expect(samples).toBe(0)
  })

  it('stops when evidence cannot be saved', async () => {
    let samples = 0
    await expect(
      evaluateCase(
        {
          id: 'test',
          kind: 'behavior',
          prompt: 'p',
          runs: 3,
          graders: [{ type: 'regex', pattern: 'ok', flags: '' }],
        },
        async () => {
          samples++
          return 'ok'
        },
        async () => true,
        async () => {
          throw new Error('evidence unavailable')
        },
      ),
    ).rejects.toThrow('evidence unavailable')
    expect(samples).toBe(1)
  })

  it('runs each arm three times and uses three independent votes per LLM grader', async () => {
    const arms: string[] = []
    const saved: string[] = []
    let votes = 0
    const result = await evaluateCase(
      {
        id: 'test',
        kind: 'behavior',
        prompt: 'prompt',
        runs: 3,
        graders: [
          { type: 'regex', pattern: '^ok$', flags: '' },
          { type: 'llm', criteria: 'correct' },
        ],
      },
      async arm => {
        arms.push(arm)
        return 'ok'
      },
      async () => {
        votes++
        return votes % 3 !== 0
      },
      async observation => {
        saved.push(observation.arm)
      },
    )
    expect(arms).toEqual(['with', 'without', 'with', 'without', 'with', 'without'])
    expect(votes).toBe(18)
    expect(saved).toEqual(arms)
    expect(result).toMatchObject({ withScores: [1, 1, 1], withoutScores: [1, 1, 1] })
    expect(result.observations).toHaveLength(6)
    expect(result.observations[0]).toEqual({
      arm: 'with',
      response: 'ok',
      grades: [
        { type: 'regex', passed: true, votes: [] },
        { type: 'llm', passed: true, votes: [true, true, false] },
      ],
    })
  })

  it('counts all sample and judge calls before starting a case', () => {
    expect(
      plannedCodexCalls({
        id: 'test',
        kind: 'behavior',
        prompt: 'p',
        runs: 3,
        graders: [
          { type: 'regex', pattern: 'ok', flags: '' },
          { type: 'llm', criteria: 'correct' },
        ],
      }),
    ).toBe(24)
  })

  it('executes each arm and judge in isolated directories and records all token usage', async () => {
    const directories: string[] = []
    const judgeModes: boolean[] = []
    const result = await evaluateCodexCase(
      {
        id: 'test',
        kind: 'behavior',
        prompt: 'prompt',
        runs: 3,
        graders: [{ type: 'llm', criteria: 'correct' }],
      },
      { with: '/with', without: '/without' },
      async (cwd, prompt, judge = false) => {
        directories.push(cwd)
        judgeModes.push(judge)
        return { text: prompt === 'prompt' ? 'answer' : 'PASS', inputTokens: 2, outputTokens: 1 }
      },
    )
    expect(result.withScores).toEqual([1, 1, 1])
    expect(result.withoutScores).toEqual([1, 1, 1])
    expect(directories.filter(dir => dir === '/with')).toHaveLength(3)
    expect(directories.filter(dir => dir === '/without')).toHaveLength(21)
    expect(judgeModes.filter(Boolean)).toHaveLength(18)
    expect(result.usage).toEqual({ inputTokens: 48, outputTokens: 24 })
  })

  it('evaluates a suite with persistent evidence and aggregates measured usage', async () => {
    const testCase = {
      id: 'a',
      kind: 'behavior' as const,
      prompt: 'p',
      runs: 3,
      graders: [{ type: 'regex' as const, pattern: 'ok', flags: '' }],
    }
    const saved: string[] = []
    const result = await evaluateCodexSuite(
      { skill: 'example', cases: [testCase, { ...testCase, id: 'b' }] },
      { with: '/with', without: '/without' },
      0.8,
      {
        invoke: async () => ({ text: 'ok', inputTokens: 2, outputTokens: 1 }),
        save: async id => {
          saved.push(id)
        },
      },
    )
    expect(result.summary).toEqual({ cases: 2, passed: 2, passRate: 1, meanDelta: 0 })
    expect(result.usage).toEqual({ inputTokens: 24, outputTokens: 12 })
    expect(result.evidenceLimits).toEqual({
      routing: 'not-measured',
      costUsd: 'unavailable',
      equivalence: 'not-established',
    })
    expect(saved.filter(id => id === 'a')).toHaveLength(6)
    expect(saved.filter(id => id === 'b')).toHaveLength(6)
  })

  it('validates every suite case before invoking a model', async () => {
    let calls = 0
    const base = { kind: 'behavior' as const, prompt: 'p', runs: 3 }
    await expect(
      evaluateCodexSuite(
        {
          skill: 'example',
          cases: [
            { ...base, id: 'a', graders: [{ type: 'regex', pattern: 'ok', flags: '' }] },
            { ...base, id: 'b', graders: [{ type: 'file_exists', path: 'x' }] },
          ],
        },
        { with: '/with', without: '/without' },
        0.8,
        {
          invoke: async () => {
            calls++
            return { text: 'ok', inputTokens: 1, outputTokens: 1 }
          },
          save: async () => {},
        },
      ),
    ).rejects.toThrow(/unsupported/i)
    expect(calls).toBe(0)
  })

  it('requires an evidence writer before any model calls', async () => {
    let calls = 0
    const io = {
      invoke: async () => {
        calls++
        return { text: 'ok', inputTokens: 1, outputTokens: 1 }
      },
    }
    await expect(
      evaluateCodexSuite(
        {
          skill: 'example',
          cases: [
            {
              id: 'a',
              kind: 'behavior',
              prompt: 'p',
              runs: 3,
              graders: [{ type: 'regex', pattern: 'ok', flags: '' }],
            },
          ],
        },
        { with: '/with', without: '/without' },
        0.8,
        io as unknown as Parameters<typeof evaluateCodexSuite>[3],
      ),
    ).rejects.toThrow(/evidence/i)
    expect(calls).toBe(0)
  })

  it('rejects duplicate case ids before evidence can be overwritten', async () => {
    const testCase = {
      id: 'a',
      kind: 'behavior' as const,
      prompt: 'p',
      runs: 3,
      graders: [{ type: 'regex' as const, pattern: 'ok', flags: '' }],
    }
    let calls = 0
    await expect(
      evaluateCodexSuite(
        { skill: 'example', cases: [testCase, testCase] },
        { with: '/with', without: '/without' },
        0.8,
        {
          invoke: async () => {
            calls++
            return { text: 'ok', inputTokens: 1, outputTokens: 1 }
          },
          save: async () => {},
        },
      ),
    ).rejects.toThrow(/duplicate/i)
    expect(calls).toBe(0)
  })

  it('rejects a case id that could escape the evidence directory', () => {
    expect(() =>
      plannedCodexCalls({
        id: '../outside',
        kind: 'behavior',
        prompt: 'p',
        runs: 3,
        graders: [{ type: 'regex', pattern: 'ok', flags: '' }],
      }),
    ).toThrow(/id/i)
  })

  it('reports case pass rate and baseline delta from measured scores', () => {
    expect(
      summarizeCodexCases(
        [
          { expectedRuns: 3, withScores: [1, 1, 1], withoutScores: [0, 0, 0] },
          { expectedRuns: 3, withScores: [0, 0, 1], withoutScores: [0, 0, 0] },
        ],
        0.8,
      ),
    ).toEqual({ cases: 2, passed: 1, passRate: 0.5, meanDelta: 2 / 3 })
  })

  it('rejects partial evaluation arms instead of reporting a pass', () => {
    expect(() =>
      summarizeCodexCases([{ expectedRuns: 3, withScores: [1], withoutScores: [0] }], 0.8),
    ).toThrow(/incomplete/i)
    expect(() =>
      summarizeCodexCases(
        [{ expectedRuns: 3, withScores: [1, 1, 1], withoutScores: [0, 0, 0, 0] }],
        0.8,
      ),
    ).toThrow(/incomplete/i)
    expect(() =>
      summarizeCodexCases(
        [{ expectedRuns: 4, withScores: [1, 1, 1], withoutScores: [0, 0, 0] }],
        0.8,
      ),
    ).toThrow(/incomplete/i)
  })
})
