import { InMemoryFileSystemService } from '@pair/content-ops'
import { next, start } from '@pair/workflows'
import { expect, it, vi } from 'vitest'
import { FLEET_EXAMPLES } from '../protocol'
import { openOutbox } from './outbox'
import { watchProjection } from './watcher'

const workspaces = [
  { platform: 'darwin', root: '/private/var/tmp/Pair Workspace' },
  { platform: 'linux', root: '/home/runner/projects/pair-worktree' },
]

// #885 T-3: fallback scans project state without a ledger and keep the last state after deletion.
it.each(workspaces)(
  'discovers a run by polling and preserves its last state after deletion on $platform',
  async ({ root }) => {
    const example = FLEET_EXAMPLES['pair.fleet.v1.run.started']
    const fs = new InMemoryFileSystemService(
      { [`${root}/.pair/fleet/redaction.json`]: '{"patterns":[]}' },
      root,
      root,
    )
    const identity = { runnerId: example.pairrunner, bootId: example.pairboot }
    const outbox = openOutbox(fs, { hub: 'https://fleet.example', runnerId: identity.runnerId })
    const run = { dir: `${root}/.pair/working/runs/${example.pairrun}`, files: fs }
    const reports: (string | undefined)[] = []
    vi.useFakeTimers({ now: Date.parse(example.time) })
    const stop = watchProjection(fs, {
      repos: [{ repo: example.pairrepo, path: root, telemetry: `${root}/.pair/working/telemetry` }],
      identity,
      outbox: () => outbox,
      after: 0,
      report: async detail => void reports.push(detail),
    })

    try {
      await vi.advanceTimersToNextTimerAsync()
      await start(
        run,
        {
          file: 'quick.yaml',
          text: 'version: 1\nname: quick\nsteps:\n  inspect: { kind: generic, skill: inspect }\n',
        },
        { card: '885' },
      )
      await next(run)
      expect(outbox.batch(0)).toEqual([])

      await vi.advanceTimersByTimeAsync(5_000)
      const projected = outbox.batch(0)
      expect(projected).toMatchObject([
        { type: 'pair.fleet.v1.run.started', pairrepo: example.pairrepo, pairrun: example.pairrun },
        { type: 'pair.fleet.v1.step.started', data: { step: 'inspect' } },
      ])

      await fs.rm(run.dir, { recursive: true })
      const reported = reports.length
      await vi.advanceTimersByTimeAsync(5_000)
      expect(reports.length).toBeGreaterThan(reported)
      expect(reports.at(-1)).toBeUndefined()
      expect(outbox.batch(0)).toEqual(projected)
    } finally {
      await stop()
      vi.useRealTimers()
    }
  },
)

// #885 AC3 · FLEET-885-01, #889 AC1: settled token usage belongs to the same run instance.
it.each(workspaces)(
  'delivers settled and appended telemetry once after a runner restart on $platform',
  verifyRestart,
)

async function verifyRestart({ root: path }: { root: string }) {
  const { pairrunner, pairboot, pairrepo, pairrun, pairinstance, time, data } =
    FLEET_EXAMPLES['pair.fleet.v1.telemetry.row']
  const telemetry = `${path}/.pair/working/telemetry`
  const file = `${telemetry}/${pairrun}--${pairinstance}.jsonl`
  const fs = new InMemoryFileSystemService(
    { [`${path}/.pair/fleet/redaction.json`]: '{"patterns":[]}' },
    path,
    path,
  )
  const context = { hub: 'https://fleet.example', runnerId: pairrunner }
  const project = (outbox: ReturnType<typeof openOutbox>) =>
    watchProjection(fs, {
      repos: [{ repo: pairrepo, path, telemetry }],
      identity: { runnerId: pairrunner, bootId: pairboot },
      outbox: () => outbox,
      after: 0,
      report: async () => {},
    })
  const write = (...rows: object[]) =>
    fs.writeFile(file, rows.map(row => JSON.stringify({ ...row, run: pairrun })).join('\n') + '\n')
  const parked = { ...data, status: 'needs-decision', reason: 'waiting for manual approval' }
  const closing = { ...data, type: 'reopen', durationMs: 0 }
  const tokens = { ...data.tokens, written: { source: 'estimated', value: 12 } }
  const settled = { ...parked, status: 'ok', durationMs: 100, tokens }
  await write(parked, closing)

  vi.useFakeTimers({ now: Date.parse(time) })
  let stop
  try {
    const original = openOutbox(fs, context)
    stop = project(original)
    await stop.snapshot(1)
    const sent = original.batch(0)
    expect(sent.map(event => event.pairseq)).toEqual([1, 2])
    await stop()
    await write(settled, closing, { ...closing })

    const reopened = openOutbox(fs, context)
    stop = project(reopened)
    await stop.snapshot(1)
    expect(reopened.batch(0).slice(0, 2)).toEqual(sent)
    expect(reopened.batch(2)).toMatchObject([
      {
        pairseq: 3,
        pairrepo,
        pairrun,
        pairinstance,
        data: { type: 'step', status: 'ok', durationMs: 100, tokens },
      },
      { pairseq: 4, data: { type: 'reopen' } },
    ])
    await stop.snapshot(1)
    expect(reopened.batch(4)).toEqual([])
  } finally {
    await stop?.()
    vi.useRealTimers()
  }
}

// #888 AC4: carry the durable relationship, never infer it from a card or run name.
it('#888 reports the fan-out parent alongside a negotiated snapshot', async () => {
  const { pairrepo, pairrunner, pairboot } = FLEET_EXAMPLES['pair.fleet.v1.run.started']
  const fs = new InMemoryFileSystemService(
    { '/repo/.pair/fleet/redaction.json': '{"patterns":[]}' },
    '/repo',
    '/repo',
  )
  const run = { files: fs, dir: '/repo/.pair/working/runs/quick-888' }
  await start(
    run,
    {
      file: 'quick.yaml',
      text: 'version: 1\nname: quick\nsteps:\n  inspect: { kind: generic, skill: inspect }\n',
    },
    { card: '888' },
  )
  const file = run.dir + '/state.json'
  const state = JSON.parse(fs.readFileSync(file))
  await fs.writeFile(
    file,
    JSON.stringify({ ...state, parentRun: 'delivery', fanoutChild: 'inspect' }),
  )
  const outbox = openOutbox(fs, { hub: 'https://fleet.example', runnerId: pairrunner })
  const stop = watchProjection(fs, {
    repos: [{ repo: pairrepo, path: '/repo', telemetry: '/repo/.pair/working/telemetry' }],
    identity: { runnerId: pairrunner, bootId: pairboot },
    outbox: () => outbox,
    after: 0,
    report: async () => {},
  })
  try {
    await stop.snapshot(2)
    expect(outbox.batch(0)).toContainEqual(
      expect.objectContaining({
        type: 'pair.fleet.v2.run.parent',
        pairrun: 'quick-888',
        data: { parentRun: 'delivery' },
      }),
    )
  } finally {
    await stop()
  }
})
