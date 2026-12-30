import { DEFAULT_BACKOFF } from '../engine/backoff'
import { RunLimitStop } from '../engine/limits'
import type { Diagnosis } from '../diagnosis'
import {
  runSteps,
  settleAgentStep,
  type StepEvent,
  type WorkflowHost,
  type AgentLaunchResult,
} from '.'
import { next, start, type StepLaunch, type RunStateFile } from '../engine'
import { createMemoryFiles } from '../engine/memory-files'
import type { StepTelemetry } from '../telemetry'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'quick.yaml' }
const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
const IMPLEMENTED = fenced({
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
})

it('#696/#704: settles a conversation from the final message even when its envelope contains other metadata', async () => {
  const files = createMemoryFiles()
  const run = { dir: DIR, files }
  await start(run, SOURCE, { card: '627' })
  const [step] = (await next(run)).ready
  const envelope = { final: IMPLEMENTED, result: { status: 'blocked' as const, summary: 'draft' } }
  const host: WorkflowHost = {
    files,
    style: 'instruction',
    isSafeText: () => true,
    launch: async () => {
      throw new Error('unexpected launch')
    },
  }
  expect(await settleAgentStep(host, run, step!, envelope)).toMatchObject({ status: 'ok', pr: 12 })
})

const REVIEWED = fenced({
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
})

type FakeSkill = (step: StepLaunch, message: string) => string | undefined | Promise<never>

/** A host whose "agents" are functions: one fake skill per skill name. */
function fakeHost(skills: Record<string, FakeSkill>) {
  const events: StepEvent[] = []
  const launched: { step: string; message: string }[] = []
  const host: WorkflowHost = {
    files: createMemoryFiles(),
    style: 'slash',
    isSafeText: text => !text.includes('`') && !text.includes('\n'),
    launch: async (step, message) => {
      launched.push({ step: step.id, message })
      const final = await (skills[step.uses] as FakeSkill)(step, message)
      return final === undefined
        ? {
            fault: {
              kind: 'crash',
              detail: 'engine exited',
              exitCode: 1,
              signal: null,
              elapsedMs: 9,
              stderrTail: [],
            },
          }
        : { final }
    },
    report: event => void events.push(event),
  }
  return { host, events, launched }
}

describe('runSteps: settings per step (#672 AC-1)', () => {
  it('telemetry records the settings the configuration resolves for each step', async () => {
    const { host } = fakeHost({
      'pair-process-implement': () => IMPLEMENTED,
      'pair-process-review': () => REVIEWED,
    })
    await start({ files: host.files, dir: DIR }, SOURCE, { card: '627' })
    await runSteps(host, DIR, {
      host: 'pair-run',
      settings: id => ({ engine: 'claude', model: id === 'review' ? 'opus' : 'sonnet' }),
    })
    const lines = host.files.readFileSync(`${DIR}/telemetry.jsonl`).trimEnd().split('\n')
    expect(lines.map(line => (JSON.parse(line) as { model?: string }).model)).toEqual([
      'sonnet',
      'opus',
      undefined,
    ])
  })
})

describe('host-kinds', () => {
  const TEXT = `version: 1
name: quick
steps:
  gate: { kind: gate, with: { gates: [quality-gate] } }
  approve:
    kind: approval
    when: { has: [risk:red] }
  after: { kind: gate, with: { gates: [quality-gate] } }
`
  const DIR = '/main/.pair/working/runs/quick-680'

  async function run(labels: string[], perform?: WorkflowHost['perform']) {
    const files = createMemoryFiles()
    await start({ files, dir: DIR }, { text: TEXT, file: 'quick.yaml' }, { card: '680' })
    const events: StepEvent[] = []
    const launched: StepLaunch[] = []
    const host: WorkflowHost = {
      files,
      style: { skill: name => name } as never,
      isSafeText: () => true,
      launch: async () => {
        throw new Error('no agent for a host kind')
      },
      card: async () => ({ labels }),
      ...(perform && { perform }),
      report: event => events.push(event),
    }
    const outcome = await runSteps(host, DIR)
    return { outcome, events, launched }
  }
  const ids = (events: StepEvent[]) => events.map(e => `${e.step}:${e.state}`)

  describe('host kinds (#680 AC-1, AC-3, AC-6)', () => {
    it('runs gate steps through perform, no agent, and reports a skipped step', async () => {
      const { outcome, events } = await run(['risk:green'], async () => ({
        status: 'ok',
        summary: 'passed',
      }))
      expect(outcome.run).toBe('done')
      expect(ids(events)).toEqual([
        'gate:running',
        'gate:ok',
        'approve:skipped',
        'after:running',
        'after:ok',
      ])
    })
    it('parks the run on an approval that returns needs-decision', async () => {
      const { outcome } = await run(['risk:red'], async step =>
        step.kind === 'approval'
          ? { status: 'needs-decision', reason: 'approval-pending', summary: 'waiting' }
          : { status: 'ok', summary: 'passed' },
      )
      expect(outcome.run).toBe('parked')
    })
    it('fails a host kind when the host has no executor', async () => {
      const { outcome, events } = await run(['risk:green'])
      expect(outcome.run).toBe('failed')
      expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'no-executor' })
    })
  })
})

describe('retries', () => {
  const result = (status: string, reason?: string): AgentLaunchResult => ({
    final: `\`\`\`json\n${JSON.stringify({ status, summary: status, reason })}\n\`\`\``,
  })
  const ok = result('ok')
  const crash: AgentLaunchResult = {
    fault: {
      kind: 'crash',
      detail: 'agent exited',
      exitCode: 1,
      signal: null,
      elapsedMs: 83,
      stderrTail: ['before exit'],
    },
  }
  const malformed = { final: 'no JSON' }

  function startTest(steps: string, answers: readonly (AgentLaunchResult | Error)[]) {
    const files = createMemoryFiles()
    const rename = files.rename
    const refused = new Map<string, { count: number; message: string }>()
    let interruptedRetry: string | undefined
    files.rename = async (from, to) => {
      const failure = refused.get(to)
      if (failure) {
        if (--failure.count === 0) refused.delete(to)
        throw new Error(failure.message)
      }
      await rename(from, to)
      if (to === statePath && interruptedRetry !== undefined) {
        const saved = state().steps[interruptedRetry]
        if (saved?.executions === 2 && saved.attempts?.[0]?.attempt === 1) {
          interruptedRetry = undefined
          throw new Error('retry reservation interrupted')
        }
      }
    }
    const run = { dir: '/run', files }
    const sent: { attempt: number; round?: number | undefined; message: string }[] = []
    const host: WorkflowHost = {
      files,
      style: 'instruction',
      isSafeText: () => true,
      launch: async ({ attempt, round }, message) => {
        const answer = answers[sent.length]
        sent.push({ attempt, round, message })
        if (!answer) throw new Error('unexpected launch')
        if (answer instanceof Error) throw answer
        return answer
      },
    }
    const text = `version: 1\nname: quick\nsteps:\n${steps}\n`
    const statePath = '/run/state.json'
    const state = () => JSON.parse(files.readFileSync(statePath)) as RunStateFile
    return {
      host,
      sent,
      state,
      source: { text, file: 'quick.yaml' },
      refuseNextTelemetryWrites: (count: number) => {
        refused.set('/run/telemetry.jsonl', { count, message: 'write refused' })
      },
      interruptResultWrite: (id: string) => {
        refused.set(`/run/steps/${id}/result.json`, {
          count: 1,
          message: 'result write interrupted',
        })
      },
      interruptRetryReservation: (id: string) => {
        interruptedRetry = id
      },
      useLegacyState: () =>
        files.writeFile(
          statePath,
          JSON.stringify(state(), (key, value) => (key === 'remainingRetries' ? undefined : value)),
        ),
      telemetry: () =>
        files
          .readFileSync('/run/telemetry.jsonl')
          .trim()
          .split('\n')
          .map(line => JSON.parse(line) as StepTelemetry),
      run: async (engine = 'fake') => {
        await start(run, { text, file: 'quick.yaml' }, { card: '704' })
        return runSteps(host, run.dir, { host: 'pair-run', settings: () => ({ engine }) })
      },
    }
  }

  const work = (options = '') => `  work: { kind: generic, skill: work${options} }`

  describe('#918: backoff between retries', () => {
    const waiting = (test: ReturnType<typeof startTest>) =>
      test.state().steps['work']?.waitingForRetry

    function fakeClock(test: ReturnType<typeof startTest>, interrupt = false) {
      const clock = { time: 1_000_000, slept: [] as number[], seen: [] as unknown[] }
      test.host.backoff = {
        policy: DEFAULT_BACKOFF,
        now: () => clock.time,
        random: () => 0,
        sleep: async ms => {
          clock.slept.push(ms)
          clock.seen.push(waiting(test))
          if (interrupt) throw new Error('interrupted')
          clock.time += ms
        },
      }
      return clock
    }

    it('AC1/AC2/AC4: spaces transient faults, shows the wait and keeps the budget', async () => {
      const test = startTest(work(', retries: 2'), [malformed, malformed, ok])
      const clock = fakeClock(test)
      expect((await test.run()).run).toBe('done')
      expect(clock.slept).toEqual([5_000, 10_000])
      expect(clock.seen[0]).toEqual({ attempt: 2, at: new Date(1_005_000).toISOString() })
      expect(test.sent.map(one => one.attempt)).toEqual([1, 2, 3])
      expect(waiting(test)).toBeUndefined()
    })

    it('AC3: a non-transient fault is retried at once', async () => {
      const test = startTest(work(', retries: 1'), [crash, ok])
      const clock = fakeClock(test)
      await test.run()
      expect(clock.slept).toEqual([])
    })

    it('AC8: a Retry-After beyond the cap parks without a new attempt', async () => {
      const limited: AgentLaunchResult = {
        fault: { ...(crash as { fault: Diagnosis }).fault, stderrTail: ['Retry-After: 900'] },
      }
      const test = startTest(work(', retries: 2'), [limited])
      fakeClock(test)
      expect((await test.run()).run).toBe('parked')
      expect(test.sent).toHaveLength(1)
    })

    it('AC5: an interrupted wait resumes the same attempt for the time left', async () => {
      const test = startTest(work(', retries: 1'), [malformed, ok])
      const first = fakeClock(test, true)
      await expect(test.run()).rejects.toThrow('interrupted')
      expect(first.slept).toEqual([5_000])
      const clock = fakeClock(test)
      clock.time += 2_000
      expect((await test.run()).run).toBe('done')
      expect(clock.slept).toEqual([3_000])
      expect(test.sent.map(one => one.attempt)).toEqual([1, 2])
    })

    it('AC5 918-R5-1: a reserved retry survives an interrupted wait at the return limit', async () => {
      const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 2, on-max: fail }`
      const test = startTest(steps, [ok, malformed, new Error('retry-started')])
      fakeClock(test, true)
      await expect(test.run()).rejects.toThrow('interrupted')
      fakeClock(test)
      await expect(test.run()).rejects.toThrow('retry-started')
      expect(test.sent.map(one => one.attempt)).toEqual([1, 1, 2])
      expect(test.state().returns?.['align']).toBe(2)
    })

    it('AC5 918-R5-1: a reserved fix retry survives an interrupted wait', async () => {
      const steps = `  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 3
    on-max: fail
    steps:
      review: { kind: review }
      fix: { kind: fix, retries: 1 }
  align:
    kind: generic
    skill: work
    return: { step: rounds, max: 1, on-max: fail }`
      const failedReview = {
        final: fenced({
          status: 'failed',
          summary: 'gap',
          verdict: 'changes-requested',
          reportPath: '.pair/working/reviews/report.md',
          reviewedHead: HEAD,
          findings: [{ id: 'gap', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }],
        }),
      }
      const test = startTest(steps, [
        { final: IMPLEMENTED },
        { final: REVIEWED },
        ok,
        failedReview,
        malformed,
        new Error('retry-started'),
      ])
      fakeClock(test, true)
      await expect(test.run()).rejects.toThrow('interrupted')
      fakeClock(test)
      await expect(test.run()).rejects.toThrow('retry-started')
      expect(test.sent.at(-1)?.attempt).toBe(2)
      expect(test.state().loops?.['rounds']?.fixLaunches).toBe(2)
    })

    it('AC5 #918/#921: a deadline during retry wait preserves the return reservation', async () => {
      const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 2, on-max: fail }`
      const test = startTest(steps, [ok, malformed, new Error('retry-started')])
      fakeClock(test)
      let expired = false
      Object.assign(test.host, { limit: () => (expired ? 'window-end' : undefined) })
      test.host.backoff!.sleep = async () => {
        expired = true
        throw new RunLimitStop('window-end')
      }
      expect((await test.run()).run).toBe('parked')
      expect(test.state().returns?.['align']).toBe(2)
      expect(test.state().steps['align']?.waitingForRetry).toBeDefined()
      expired = false
      fakeClock(test)
      await expect(test.run()).rejects.toThrow('retry-started')
      expect(test.state().returns?.['align']).toBe(2)
    })

    it('AC4/AC5 918-R1-1: a host without backoff drops the wait when the attempt starts', async () => {
      const test = startTest(work(', retries: 1'), [malformed, ok])
      fakeClock(test, true)
      await expect(test.run()).rejects.toThrow('interrupted')
      delete test.host.backoff
      const seen: unknown[] = []
      const { launch } = test.host
      test.host.launch = async (...args) => {
        seen.push(waiting(test))
        return launch(...args)
      }
      expect((await test.run()).run).toBe('done')
      expect(seen).toEqual([undefined])
      expect(waiting(test)).toBeUndefined()
    })

    it.each([
      ['ok', true],
      ['failed', true],
      ['ok', false],
    ] as const)(
      'AC4/AC5 918-R1-1: a %s host step leaves no wait (waiting host: %s)',
      async (status, waits) => {
        const test = startTest('  work: { kind: labels, with: { add: [x] } }', [])
        if (waits) fakeClock(test)
        const seen: unknown[] = []
        test.host.perform = async () => {
          seen.push(waiting(test))
          return { status, summary: status }
        }
        await start({ files: test.host.files, dir: '/run' }, test.source, { card: '704' })
        const state = test.state()
        await test.host.files.writeFile(
          '/run/state.json',
          JSON.stringify({
            ...state,
            steps: {
              work: {
                state: 'pending',
                executions: 1,
                waitingForRetry: { attempt: 2, at: new Date(0).toISOString() },
              },
            },
          }),
        )
        await runSteps(test.host, '/run', { host: 'pair-run', settings: () => ({}) })
        expect(seen).toEqual([undefined])
        expect(waiting(test)).toBeUndefined()
      },
    )
    it('AC3 918-R1-2: stderr wording does not make a crash transient', async () => {
      const noisy: AgentLaunchResult = {
        fault: {
          ...(crash as { fault: Diagnosis }).fault,
          stderrTail: ['sets the request timeout'],
        },
      }
      const test = startTest(work(', retries: 1'), [noisy, ok])
      const clock = fakeClock(test)
      await test.run()
      expect(clock.slept).toEqual([])
    })
  })

  describe('#704: process retries', () => {
    it.each([1, 2])(
      '#704 F18: settles a persisted exhausted attempt from its original execution after %i refused writes',
      async count => {
        const test = startTest(work(', retries: 0'), [crash])
        test.interruptResultWrite('work')
        await expect(test.run('first-engine')).rejects.toThrow('result write interrupted')
        test.refuseNextTelemetryWrites(count)
        expect((await test.run('later-engine')).run).toBe('parked')
        expect(test.sent).toHaveLength(1)
        expect(test.telemetry()[0]).toMatchObject({
          engine: 'first-engine',
          durationMs: 83,
          tokens: { read: { value: null, source: 'unknown' } },
          diagnosis: { kind: 'crash' },
        })
      },
    )

    it('relaunches a crashed agent with the identical message and next attempt (AC-2)', async () => {
      const test = startTest(work(', retries: 1'), [crash, ok])
      expect((await test.run()).run).toBe('done')
      expect(test.sent.map(attempt => attempt.attempt)).toEqual([1, 2])
      expect(test.sent[1]?.message).toBe(test.sent[0]?.message)
    })

    it('relaunches an invalid result with its validation detail appended (#835 AC-6)', async () => {
      const test = startTest(work(', retries: 1'), [malformed, ok])
      expect((await test.run()).run).toBe('done')
      expect(test.sent.map(attempt => attempt.attempt)).toEqual([1, 2])
      expect(test.sent[1]?.message).toContain('no fenced json block')
      expect(test.sent[1]?.message).not.toContain('no JSON')
    })

    it.each([
      [crash, 'parked', 'blocked', 'fault'],
      [malformed, 'failed', 'failed', 'invalid-result'],
    ] as const)(
      'uses the last fault when retries are exhausted (AC-3)',
      async (last, run, state, reason) => {
        const test = startTest(work(', retries: 1'), [crash, last])
        expect(await test.run()).toMatchObject({ run, last: { state, reason } })
        expect(test.sent).toHaveLength(2)
      },
    )

    it.each([
      { path: 'work', steps: work(', retries: 0') },
      {
        path: 'loop/work/round-1',
        steps: `  loop:\n    kind: loop\n    until: work\n    max: 1\n    on-max: fail\n    steps:\n    ${work(', retries: 0')}`,
      },
    ])('#704 F2: finalizes the recorded fault at $path on resume (AC-2, AC-3)', async row => {
      const test = startTest(row.steps, [crash, ok])
      test.interruptResultWrite(row.path)
      await expect(test.run()).rejects.toThrow('result write interrupted')

      expect(await test.run()).toMatchObject({ run: 'parked', last: { reason: 'fault' } })
      expect(test.sent.map(attempt => attempt.attempt)).toEqual([1])
      expect(test.telemetry().filter(entry => entry.diagnosis !== undefined)).toHaveLength(1)
    })

    it.each([
      { id: 'work', round: undefined, steps: work(', retries: 1') },
      {
        id: 'loop/work',
        round: 1,
        steps: `  loop:\n    kind: loop\n    until: work\n    max: 1\n    on-max: fail\n    steps:\n    ${work(', retries: 1')}`,
      },
    ])('#704 F10: restores fault telemetry for $id after reservation (AC-4)', async row => {
      const test = startTest(row.steps, [crash, ok])
      test.interruptRetryReservation(row.id)
      await expect(test.run()).rejects.toThrow('retry reservation interrupted')
      const outcome = await test.run()
      expect(outcome).toMatchObject({
        run: 'done',
        faults: [{ step: row.id, attempts: [{ attempt: 1, kind: 'crash' }] }],
      })

      const entries = test.telemetry().filter(entry => entry.type === 'step')
      expect(entries).toEqual([
        expect.objectContaining({
          step: row.id,
          host: 'pair-run',
          engine: 'fake',
          attempt: 1,
          ...(row.round !== undefined && { round: row.round }),
          reason: 'fault',
          diagnosis: {
            kind: 'crash',
            detail: '[redacted]',
            exitCode: 1,
            signal: null,
            elapsedMs: 83,
            stderrTail: ['[redacted]'],
          },
        }),
        expect.objectContaining({ step: row.id, status: 'ok' }),
      ])

      await test.run()
      expect(test.telemetry().filter(entry => entry.diagnosis !== undefined)).toHaveLength(1)
    })

    it.each([
      { retries: 1, legacy: false },
      { retries: 2, legacy: false },
      { retries: 1, legacy: true },
    ])(
      '#704 F2: resumes with the unspent part of a budget of $retries (AC-2, legacy=$legacy)',
      async ({ retries, legacy }) => {
        const test = startTest(work(`, retries: ${retries}`), [
          crash,
          new Error('interrupted'),
          crash,
          ok,
        ])
        await expect(test.run()).rejects.toThrow('interrupted')
        expect(test.state().steps['work']).toMatchObject({ state: 'running', executions: 2 })
        if (legacy) await test.useLegacyState()

        expect(await test.run()).toMatchObject({ run: retries === 1 ? 'parked' : 'done' })
        expect(test.sent.map(attempt => attempt.attempt)).toEqual(
          retries === 1 ? [1, 2, 3] : [1, 2, 3, 4],
        )
        expect(new Set(test.sent.map(attempt => attempt.message)).size).toBe(1)
      },
    )

    it('#752 F7: reports return exhaustion after a process fault (AC6)', async () => {
      const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 1, on-max: fail }`
      const test = startTest(steps, [ok, crash])
      const outcome = await test.run()
      expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'return-max' } })
      expect(test.sent).toHaveLength(2)
      expect(outcome.faults).toMatchObject([{ step: 'align', attempts: [{ kind: 'crash' }] }])
    })

    it('#752 F7: reports exhausted alignment after a replay and prior fault', async () => {
      const steps = `  review: { kind: generic, skill: work }
  align:
    kind: generic
    skill: work
    retries: 1
    return: { step: review, max: 3, on-max: fail }`
      const test = startTest(steps, [ok, crash, ok, ok, crash])
      expect(await test.run()).toMatchObject({ run: 'failed', last: { reason: 'return-max' } })
      expect(test.sent).toHaveLength(5)
    })

    it('routes the exhausted fault through blocked escalation (AC-3)', async () => {
      const steps = `${work(', retries: 0, escalate: { blocked: continue }')}
  fallback: { kind: generic, skill: work, when: { output: work.status, is: [blocked] } }`
      const test = startTest(steps, [crash, ok])
      expect(await test.run()).toMatchObject({ run: 'done', last: { step: 'fallback' } })
    })

    it('keeps legacy fault handling when retries is absent (AC-2)', async () => {
      const test = startTest(work(), [crash])
      expect(await test.run()).toMatchObject({ run: 'failed', last: { reason: 'no-result' } })
      expect(test.sent).toHaveLength(1)
    })

    it.each(['failed', 'blocked', 'needs-decision'])(
      'never retries a returned %s (AC-2)',
      async status => {
        const agent = '  work: { kind: implement, retries: 2 }'
        const test = startTest(agent, [result(status, 'invalid-result')])
        expect(await test.run()).toMatchObject({ last: { state: status } })
        expect(test.sent).toHaveLength(1)
      },
    )

    it('retries a loop child within its one allowed round (AC-5)', async () => {
      const steps = `  loop:
    kind: loop
    until: work
    max: 1
    on-max: fail
    steps:
    ${work(', retries: 1')}`
      const test = startTest(steps, [crash, ok])
      expect((await test.run()).run).toBe('done')
      expect(test.sent.map(attempt => attempt.round)).toEqual([1, 1])
    })
  })

  it('#704 AC-4: records every fault even when a retry succeeds', async () => {
    const test = startTest(work(', retries: 2'), [crash, crash, ok])
    const outcome = await test.run()
    const diagnosis = {
      kind: 'crash',
      detail: 'agent exited',
      exitCode: 1,
      signal: null,
      elapsedMs: 83,
      stderrTail: ['before exit'],
    }
    const attempts = [1, 2].map(attempt => ({
      ...diagnosis,
      attempt,
      origin: { host: 'pair-run', engine: 'fake' },
    }))
    expect(test.state().steps['work']).toMatchObject({ state: 'ok', executions: 3, attempts })
    const safeDiagnosis = { ...diagnosis, detail: '[redacted]', stderrTail: ['[redacted]'] }
    expect(test.telemetry().filter(entry => entry.type === 'step')).toEqual([
      expect.objectContaining({ attempt: 1, reason: 'fault', diagnosis: safeDiagnosis }),
      expect.objectContaining({ attempt: 2, reason: 'fault', diagnosis: safeDiagnosis }),
      expect.objectContaining({ attempt: 3, status: 'ok' }),
    ])
    expect(outcome.faults).toEqual([{ step: 'work', attempts }])
  })
})
