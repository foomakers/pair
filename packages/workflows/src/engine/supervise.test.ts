import { next, record, recordFault, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

describe('supervisor', () => {
  const dir = '/main/.pair/working/runs/quick-737'
  const source = {
    file: 'workflows/quick.yaml',
    text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  build:
    kind: implement
    escalate: { blocked: stop, failed: stop }
`,
  }
  const blocked = { status: 'blocked', summary: 'dirty worktree', reason: 'dirty' }

  describe('#737 T-2: supervisor before escalation and durable history', () => {
    it('supervises a watchdog stall before falling back to the step escalation (F-737-02)', async () => {
      const calls: string[] = []
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async event => {
          calls.push(event.event)
        },
        observeOutcome: () => calls.push('escalate'),
      } satisfies RunDirectory
      await start(
        run,
        { ...source, text: source.text.replace('[blocked]', '[stall]') },
        { card: '737' },
      )
      const launch = (await next(run)).ready[0]!
      await recordFault(run, launch, { kind: 'idle', detail: 'watchdog timeout' })
      await record(run, launch.id, blocked)

      expect(calls).toEqual(['stall', 'escalate'])
    })

    it('supervises loop exhaustion before falling back to the loop escalation (F-737-02)', async () => {
      const calls: string[] = []
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async event => {
          calls.push(event.event)
        },
        observeOutcome: outcome => calls.push(outcome.status),
      } satisfies RunDirectory
      await start(
        run,
        {
          file: source.file,
          text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [exhausted] }
steps:
  rounds:
    kind: loop
    until: check
    max: 1
    escalate: { exhausted: stop }
    steps:
      check: { kind: implement }
`,
        },
        { card: '737' },
      )
      const launch = (await next(run)).ready[0]!
      await record(run, launch.id, { status: 'failed', summary: 'check failed' })

      expect(calls).toEqual(['exhausted', 'exhausted'])
    })

    it('delivers a configured outcome before escalation, and logs the event and directive', async () => {
      const calls: string[] = []
      const events: unknown[] = []
      const directive = { do: 'park', note: 'needs attention' }
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async (event: unknown) => {
          calls.push('supervise')
          events.push(event)
          return directive
        },
        observeOutcome: () => calls.push('escalate'),
      } satisfies RunDirectory
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)

      expect(calls[0]).toBe('supervise')
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        event: 'blocked',
        run: { id: 'quick-737', workflow: 'quick', card: '737', step: 'build', attempt: 1 },
        diagnosis: expect.anything(),
        history: [],
      })
      const lines = run.files
        .readFileSync(`${dir}/events.jsonl`)
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
      expect(lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event: 'blocked' }),
          expect.objectContaining(directive),
        ]),
      )
    })

    it('does not call the supervisor for a status outside on', async () => {
      const supervise = vi.fn()
      const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', { status: 'failed', summary: 'failed' })
      expect(supervise).not.toHaveBeenCalled()
      expect((await next(run)).run).toBe('failed')
    })

    it('rebuilds history from events.jsonl when resuming', async () => {
      const supervise = vi.fn().mockResolvedValue({ do: 'park', note: 'still blocked' })
      const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      const prior = run.files
        .readFileSync(`${dir}/events.jsonl`)
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect(supervise).toHaveBeenCalledTimes(2)
      expect(supervise.mock.calls[1]?.[0]).toMatchObject({ history: prior, run: { attempt: 2 } })
    })
  })

  describe('#737 T-2: intervention boundaries', () => {
    it('keeps history valid when supervision returns no directive', async () => {
      const supervise = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ do: 'park', note: 'stop' })
      const run = { dir, files: createMemoryFiles(), supervise } satisfies RunDirectory
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      const history = run.files
        .readFileSync(`${dir}/events.jsonl`)
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect(supervise.mock.calls[1]?.[0].history).toEqual(history)
    })

    it('persists the event before invoking the supervisor', async () => {
      const files = createMemoryFiles()
      let persisted: unknown
      const run: RunDirectory = {
        dir,
        files,
        supervise: async () => {
          persisted = JSON.parse(files.readFileSync(`${dir}/events.jsonl`).trim())
          expect(persisted).toEqual(expect.objectContaining({ event: 'blocked' }))
          expect(persisted).not.toHaveProperty('history')
          return { do: 'retry', note: 'fixed' }
        },
      }
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect(persisted).toMatchObject({ event: 'blocked', diagnosis: blocked })
    })

    it('does not apply stop escalation while the supervisor is intervening', async () => {
      const files = createMemoryFiles()
      let during: string | undefined
      const run: RunDirectory = {
        dir,
        files,
        supervise: async () => {
          during = (await next(run)).run
          return { do: 'retry', note: 'fixed' }
        },
      }
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect(during).toBe('running')
    })

    it('preserves events appended during supervision in the resumed history', async () => {
      const files = createMemoryFiles()
      const path = `${dir}/events.jsonl`
      const intervening = { do: 'wait', note: 'waiting for a repair' }
      const supervise = vi
        .fn()
        .mockImplementationOnce(async () => {
          await files.writeFile(path, `${files.readFileSync(path)}${JSON.stringify(intervening)}\n`)
          return { do: 'retry', note: 'fixed' }
        })
        .mockResolvedValueOnce({ do: 'park', note: 'still blocked' })
      const run = { dir, files, supervise } satisfies RunDirectory
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      await start(run, source, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect(supervise.mock.calls[1]?.[0].history).toContainEqual(intervening)
    })
  })

  describe('#737 T-2: apply supervisor directives before escalation', () => {
    it('keeps the reconciliation hold across resume (Q922-03)', async () => {
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'park', note: 'inspect the write' }),
      } satisfies RunDirectory
      const workflow = {
        ...source,
        text: source.text.replace('on: [blocked]', 'on: [needs-decision]'),
      }
      const options = { card: '922' }
      await start(run, workflow, options)
      const first = await next(run)
      await record(run, first.ready[0]!.id, {
        status: 'needs-decision',
        summary: 'Reconcile possible agent host writes',
        reason: 'agent-host-writes-unverified',
      })

      expect(await start(run, workflow, options)).toMatchObject({ status: 'parked' })
    })

    it('retries a blocked loop child in the same round (F-737-03)', async () => {
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'retry', note: 'fixed' }),
      } satisfies RunDirectory
      await start(
        run,
        {
          file: source.file,
          text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  rounds:
    kind: loop
    until: work
    max: 1
    on-max: escalate
    steps:
      work: { kind: implement, escalate: { blocked: continue } }
`,
        },
        { card: '737' },
      )
      const first = await next(run)
      await record(run, first.ready[0]!.id, blocked)
      const retry = await next(run)
      expect(retry.ready[0]).toMatchObject({ id: first.ready[0]!.id, attempt: 2 })
    })
    it('continues to the next loop round after a blocked last child (F-737-13)', async () => {
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'continue', note: 'proceed' }),
      } satisfies RunDirectory
      await start(
        run,
        {
          file: source.file,
          text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  rounds:
    kind: loop
    until: work
    max: 2
    on-max: escalate
    steps:
      work: { kind: implement, escalate: { blocked: stop } }
`,
        },
        { card: '737' },
      )
      const first = await next(run)
      await record(run, first.ready[0]!.id, blocked)
      expect((await next(run)).ready[0]).toMatchObject({ id: first.ready[0]!.id })
    })
    it('continues to the next child in the same round (F-737-15)', async () => {
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'continue', note: 'proceed' }),
      } satisfies RunDirectory
      await start(
        run,
        {
          file: source.file,
          text: `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [failed] }
steps:
  rounds:
    kind: loop
    until: check
    max: 2
    on-max: escalate
    steps:
      prepare: { kind: implement }
      check: { kind: implement }
`,
        },
        { card: '737' },
      )
      const first = await next(run)
      await record(run, first.ready[0]!.id, { status: 'failed', outputs: {} })
      expect((await next(run)).ready[0]?.id).toBe('rounds/check')
    })
    const twoSteps = {
      ...source,
      text: `${source.text}  later: { kind: implement }\n`,
    }

    it('retries the blocked step instead of applying stop escalation', async () => {
      const observeOutcome = vi.fn()
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'retry', note: 'fixed' }),
        observeOutcome,
      } satisfies RunDirectory
      await start(run, twoSteps, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)

      expect((await next(run)).ready[0]).toMatchObject({ id: 'build', attempt: 2 })
      expect(observeOutcome).not.toHaveBeenCalled()
    })

    it('continues to the next step instead of applying stop escalation', async () => {
      const observeOutcome = vi.fn()
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'continue', note: 'proceed' }),
        observeOutcome,
      } satisfies RunDirectory
      await start(run, twoSteps, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)

      expect((await next(run)).ready[0]?.id).toBe('later')
      expect(observeOutcome).not.toHaveBeenCalled()
    })

    it.each(['review', 'gate', 'approval'])('refuses to skip a %s step', async kind => {
      const protectedSource = {
        ...source,
        text:
          source.text.replace(
            'kind: implement',
            `kind: ${kind}${kind === 'gate' ? '\n    with: { checks: [head-unchanged] }' : ''}`,
          ) + '  later: { kind: implement }\n',
      }
      const observeOutcome = vi.fn()
      const run = {
        dir,
        files: createMemoryFiles(),
        supervise: async () => ({ do: 'continue', note: 'proceed' }),
        observeOutcome,
      } satisfies RunDirectory
      await start(run, protectedSource, { card: '737' })
      await next(run)
      await record(run, 'build', blocked)
      expect((await next(run)).ready.some(step => step.id === 'later')).toBe(false)
      expect(observeOutcome).toHaveBeenCalled()
    })
  })
})
