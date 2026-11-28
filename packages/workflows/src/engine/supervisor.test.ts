import { next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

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
