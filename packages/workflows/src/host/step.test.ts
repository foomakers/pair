import { runSteps, type StepEvent, type WorkflowHost } from '.'
import { start, type StepLaunch } from '../engine'
import { readState } from '../engine/store'
import { createMemoryFiles } from '../engine/memory-files'
import type { ScriptRun } from './script'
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

describe('runSteps: delegated implementation activation (#723 F8)', () => {
  it.each([
    ['Review', 'Review', 'done', ['skill sets Review', 'implementation starts']],
    ['none', 'none', 'done', ['implementation starts']],
    ['Done', 'none', 'done', ['implementation starts', 'host sets Done']],
    ['Review', 'Review', 'skipped', []],
  ] as const)('hands off state %s as %s for a %s run', async (state, target, result, expected) => {
    const board: string[] = []
    const { host, launched } = fakeHost({
      'pair-process-implement': (_step, message) => {
        if (result === 'skipped')
          return fenced({ status: 'failed', reason: 'card-held', summary: 'Held by alice' })
        const startState = /^- board-state: (.+)$/m.exec(message)?.[1] ?? 'In Progress'
        if (startState !== 'none') board.push(`skill sets ${startState}`)
        board.push('implementation starts')
        return IMPLEMENTED
      },
    })
    const text = `version: 1\nname: quick\nsteps:\n  implement: { kind: implement, state: ${state} }\n`
    await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

    const outcome = await runSteps(
      {
        ...host,
        transition: async event => {
          if (event.state === 'running') board.push('host sets start state')
          if (event.state === 'ok' && state === 'Done') board.push('host sets Done')
        },
      },
      DIR,
    )

    expect(outcome.run).toBe(result)
    expect(board).toEqual(expected)
    expect(launched[0]?.message).toContain(`- board-state: ${target}\n`)
  })

  it.each([
    ['', '', undefined],
    ['', ', with: { assignee: alice }', 'alice'],
    ['assign: none\n', '', 'none'],
    ['assign: none\n', ', assign: alice', 'alice'],
    ['assign: me\n', ', with: { assignee: alice }', undefined],
  ] as const)(
    '#723 F12: delegates assignment with workflow %j and step options %j',
    async (workflow, options, expected) => {
      const { host, launched } = fakeHost({ 'pair-process-implement': () => IMPLEMENTED })
      const text = `version: 1\nname: quick\n${workflow}steps:\n  implement: { kind: implement, state: Review${options} }\n`
      await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

      expect((await runSteps({ ...host, transition: async () => {} }, DIR)).run).toBe('done')
      expect(/^- assignee: (.+)$/m.exec(launched[0]?.message ?? '')?.[1]).toBe(expected)
    },
  )

  it('#723 F12: warns before launch when clearing the assignee requires a host hook', async () => {
    const { host, events, launched } = fakeHost({
      'pair-process-implement': () => {
        expect(events[0]).toMatchObject({
          state: 'running',
          summary: expect.stringMatching(/Warning:.*unassign.*assignCard/),
        })
        return IMPLEMENTED
      },
    })
    const text = `version: 1\nname: quick\nassign: unassign\nsteps:\n  implement: { kind: implement }\n`
    await start({ files: host.files, dir: DIR }, { text, file: 'quick.yaml' }, { card: '627' })

    expect((await runSteps(host, DIR)).run).toBe('done')
    expect(launched[0]?.message).toContain('- assignee: none\n')
  })
})

describe('classify step (#835)', () => {
  const dir = '/runs/classify-835'
  const ran = (stdout: string, over: Partial<ScriptRun> = {}): ScriptRun => ({
    exitCode: 0,
    stdout,
    stderr: '',
    timedOut: false,
    elapsedMs: 5,
    ...over,
  })
  async function go(
    steps: string,
    runScript: (step: StepLaunch, stdin: string) => Promise<ScriptRun>,
    skills: Record<string, FakeSkill> = {},
  ) {
    const { host, events, launched } = fakeHost(skills)
    const readResultFacts = vi.fn()
    const text = `version: 1\nname: classify\nsteps:\n${steps}`
    await start({ files: host.files, dir }, { text, file: 'classify.yaml' }, { card: '835' })
    const outcome = await runSteps({ ...host, runScript, readResultFacts }, dir)
    const outputs = (id: string) => readState({ files: host.files, dir })?.steps[id]?.outputs
    return { outcome, events, launched, outputs, readResultFacts }
  }

  it('stores each classifier output under its own id and feeds the script stdin (AC-1, AC-3)', async () => {
    const stdin: Record<string, unknown> = {}
    const { launched, outputs, outcome } = await go(
      `  first: { kind: classify, script: ./a.sh, outputs: { tier: string } }
  shared: { kind: generic, skill: shared }
  second: { kind: classify, script: ./b.sh, outputs: { tier: string } }
`,
      async (step, input) => {
        stdin[step.id] = JSON.parse(input)
        return ran(JSON.stringify({ tier: step.id === 'first' ? 'green' : 'red' }), {
          stderr: 'log',
        })
      },
      { shared: () => fenced({ status: 'ok', summary: 'shared' }) },
    )
    expect(outcome.run).toBe('done')
    expect(launched.map(one => one.step)).toEqual(['shared'])
    expect(outputs('first')).toEqual({ tier: 'green' })
    expect(outputs('second')).toEqual({ tier: 'red' })
    expect(stdin['first']).toMatchObject({
      context: { card: '835', step: 'first' },
      inputs: { card: '835' },
    })
  })

  it.each([
    ['script-failed', ran('', { exitCode: 2 })],
    ['timeout', ran('', { exitCode: null, timedOut: true })],
    ['invalid-result', ran('not json')],
    ['invalid-result', ran('{"tier":"purple"}')],
  ])('fails a script with %s and stores nothing (AC-4, AC-5)', async (reason, result) => {
    const { outcome, outputs } = await go(
      `  work: { kind: classify, script: ./a.sh, outputs: { tier: [green, yellow] } }\n`,
      async () => result,
    )
    expect(outcome).toMatchObject({ run: 'failed', last: { state: 'failed', reason } })
    expect(outputs('work') ?? {}).toEqual({})
  })

  it('names each violated field in the detail (AC-5)', async () => {
    const { outcome } = await go(
      `  work: { kind: classify, script: ./a.sh, outputs: { tier: [green, yellow] } }\n`,
      async () => ran('{"tier":"purple"}'),
    )
    expect(outcome.last?.detail).toMatch(/^tier: /)
  })

  it('reruns a failing script as it is under retries (AC-4)', async () => {
    const results = [ran('', { exitCode: 1 }), ran('{"tier":"green"}')]
    const runScript = vi.fn(async () => results.shift() as ScriptRun)
    const { outcome, outputs } = await go(
      `  work: { kind: classify, script: ./a.sh, retries: 1, outputs: { tier: string } }\n`,
      runScript,
    )
    expect(outcome.run).toBe('done')
    expect(runScript).toHaveBeenCalledTimes(2)
    expect(outputs('work')).toEqual({ tier: 'green' })
  })

  it('retries a prompt classifier with the field detail, not the raw output (AC-6)', async () => {
    const answers = [
      'RAW-MARKER ' + fenced({ status: 'ok', summary: 'x', tier: 'purple' }),
      fenced({ status: 'ok', summary: 'x', tier: 'green' }),
    ]
    const { outcome, launched } = await go(
      `  work: { kind: classify, prompt: Classify the card, retries: 1, outputs: { tier: [green, yellow] } }\n`,
      async () => ran(''),
      { '': () => answers.shift() },
    )
    expect(outcome.run).toBe('done')
    expect(launched[0]?.message).not.toContain('previous result was rejected')
    expect(launched[1]?.message).toContain('previous result was rejected')
    expect(launched[1]?.message).toContain('tier: ')
    expect(launched[1]?.message).not.toContain('RAW-MARKER')
  })

  it('writes and confirms no label when it ends ok (AC-7)', async () => {
    const { outcome, readResultFacts } = await go(
      `  work: { kind: classify, script: ./a.sh, outputs: { tier: string } }\n`,
      async () => ran('{"tier":"green"}'),
    )
    expect(outcome.run).toBe('done')
    expect(readResultFacts).not.toHaveBeenCalled()
  })
})

describe('step-gates', () => {
  const TEXT = (gates: string) => `version: 1
name: quick
steps:
  implement: { kind: implement${gates} }
`
  const DIR = '/main/.pair/working/runs/quick-729'
  const OK = `\`\`\`json
{ "status": "ok", "summary": "done", "branch": "feature/US-729-x", "pr": 1, "head": "${'a'.repeat(40)}" }
\`\`\``
  const FAILED = '```json\n{ "status": "failed", "summary": "no" }\n```'

  it.each([{ unattempted: ['T-1', 'T-2'] }, { unattempted: undefined }])(
    'records partial implementation without relaunching (%j)',
    async ({ unattempted }) => {
      const sent: string[] = []
      const final =
        '```json\n' +
        JSON.stringify({
          status: 'failed',
          summary: 'partial',
          reason: 'tasks-unattempted',
          unattempted,
        }) +
        '\n```'
      const { outcome } = await run('', final, undefined, sent)
      expect(sent).toHaveLength(1)
      expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'tasks-unattempted' } })
    },
  )

  async function run(
    gates: string,
    final: string,
    runGates?: WorkflowHost['runGates'],
    sent: string[] = [],
  ) {
    const files = createMemoryFiles()
    await start({ files, dir: DIR }, { text: TEXT(gates), file: 'quick.yaml' }, { card: '729' })
    const events: StepEvent[] = []
    const host: WorkflowHost = {
      files,
      style: { skill: name => name } as never,
      isSafeText: () => true,
      launch: async (_step, message) => {
        sent.push(message)
        return { final }
      },
      ...(runGates && { runGates }),
      report: event => events.push(event),
    }
    const outcome = await runSteps(host, DIR)
    return { outcome, events }
  }

  describe('step gates: validation the host runs after an ok step (#729 AC-7)', () => {
    it('runs the entries after an ok step, and the step stays ok when they pass', async () => {
      const seen: (readonly string[])[] = []
      const { outcome } = await run(", gates: ['target:pr']", OK, async entries => {
        seen.push(entries)
        return undefined
      })
      expect(outcome.run).toBe('done')
      expect(seen).toEqual([['target:pr']])
    })
    it('fails the step with the gate result when an entry is red', async () => {
      const { outcome, events } = await run(", gates: ['command:x']", OK, async () => ({
        status: 'failed',
        reason: 'gate-failed: command:x',
        summary: 'gate command:x failed',
      }))
      expect(outcome.run).toBe('failed')
      expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'gate-failed: command:x' })
    })
    it('runs no gate when the step itself failed or declares none', async () => {
      let calls = 0
      const spy = async () => {
        calls += 1
        return undefined
      }
      await run(", gates: ['target:pr']", FAILED, spy)
      await run('', OK, spy)
      expect(calls).toBe(0)
    })
    it('fails loudly when the host cannot run gates', async () => {
      const { events } = await run(", gates: ['target:pr']", OK)
      expect(events.at(-1)).toMatchObject({ state: 'failed', reason: 'no-executor' })
    })
  })

  it('does not relaunch a skill when a declared post-step gate fails', async () => {
    const sent: string[] = []
    const { outcome } = await run(
      ", gates: ['command:x']",
      OK,
      async () => ({
        status: 'failed',
        reason: 'gate-failed: command:x',
        summary: 'red gate',
      }),
      sent,
    )
    expect(sent).toHaveLength(1)
    expect(outcome).toMatchObject({ run: 'failed', last: { reason: 'gate-failed: command:x' } })
  })
})
