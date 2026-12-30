import { FLEET_V2_SNAPSHOT, type FleetEvent, type FleetEventType } from './types'

const repo = 'foomakers/pair'
const runnerId = 'rnr_example'
const runId = 'implement-878'
const instanceId = 'inst_example'
const time = '2026-12-22T15:04:05.120Z'
const execution = { step: 'review', kind: 'review', attempt: 2, round: 1 }

const shared = (pairseq: number) => ({
  specversion: '1.0' as const,
  id: `00000000-0000-4000-8000-${String(pairseq).padStart(12, '0')}`,
  source: `pair-runner/${runnerId}`,
  time,
  pairseq,
  pairrunner: runnerId,
  pairboot: 'boot_example',
})

const runner = (seq: number) =>
  ({
    ...shared(seq),
    subject: runnerId,
    pairrepo: '',
    pairrun: '',
    pairinstance: '',
  }) as const

const run = (seq: number) =>
  ({
    ...shared(seq),
    subject: `${repo}#878/${runId}/${instanceId}`,
    pairrepo: repo,
    pairrun: runId,
    pairinstance: instanceId,
  }) as const

export const FLEET_EXAMPLES = {
  'pair.fleet.v1.runner.hello': {
    ...runner(1),
    type: 'pair.fleet.v1.runner.hello',
    data: { protocol: [1, 2], cliVersion: '0.5.2', engines: ['claude'], repos: [repo], slots: 2 },
  },
  'pair.fleet.v1.runner.heartbeat': {
    ...runner(2),
    type: 'pair.fleet.v1.runner.heartbeat',
    data: { activeRuns: 1 },
  },
  'pair.fleet.v1.runner.bye': {
    ...runner(3),
    type: 'pair.fleet.v1.runner.bye',
    data: {},
  },
  'pair.fleet.v1.run.snapshot': {
    ...run(4),
    type: 'pair.fleet.v1.run.snapshot',
    data: {
      state: 'running',
      workflow: {
        name: 'implement',
        hash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      },
      card: '878',
      steps: [{ step: 'review', state: 'running', executions: 2, round: 1 }],
    },
  },
  'pair.fleet.v1.run.started': {
    ...run(5),
    type: 'pair.fleet.v1.run.started',
    data: { workflow: 'implement', card: '878' },
  },
  'pair.fleet.v1.run.ended': {
    ...run(6),
    type: 'pair.fleet.v1.run.ended',
    data: { status: 'parked', reason: 'One decision is pending.' },
  },
  'pair.fleet.v1.step.started': {
    ...run(7),
    type: 'pair.fleet.v1.step.started',
    data: execution,
  },
  'pair.fleet.v1.step.ended': {
    ...run(8),
    type: 'pair.fleet.v1.step.ended',
    data: { ...execution, state: 'needs-decision', summary: 'Review complete.' },
  },
  'pair.fleet.v1.step.parked': {
    ...run(9),
    type: 'pair.fleet.v1.step.parked',
    data: {
      ...execution,
      state: 'needs-decision',
      action: 'stop',
      reason: 'One decision is pending.',
    },
  },
  'pair.fleet.v1.step.fault': {
    ...run(10),
    type: 'pair.fleet.v1.step.fault',
    data: {
      ...execution,
      fault: {
        kind: 'timeout',
        exitCode: null,
        signal: 'SIGTERM',
        elapsedMs: 120_000,
        timeoutSeconds: 120,
        stderrTail: ['Process stopped.'],
        detail: 'The review reached its time limit.',
      },
    },
  },
  'pair.fleet.v1.telemetry.row': {
    ...run(11),
    type: 'pair.fleet.v1.telemetry.row',
    data: {
      ...execution,
      type: 'step',
      schema: 2,
      workflow: 'implement',
      uses: 'pair-process-review',
      host: 'pair-run',
      engine: 'claude',
      startedAt: time,
      durationMs: 1250,
      status: 'needs-decision',
      tokens: {
        read: { source: 'measured', value: 1200 },
        cached: { source: 'unknown', value: null },
        written: { source: 'measured', value: 240 },
      },
    },
  },
  'pair.fleet.v1.log.chunk': {
    ...run(12),
    type: 'pair.fleet.v1.log.chunk',
    data: {
      step: 'review',
      attempt: 2,
      round: 1,
      offset: 0,
      final: true,
      text: 'Review complete.\n',
    },
  },
} as const satisfies {
  readonly [Type in Extract<FleetEventType, `pair.fleet.v1.${string}`>]: FleetEvent<Type>
}

export const FLEET_V2_SNAPSHOT_EXAMPLE = {
  ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'],
  ...run(13),
  type: FLEET_V2_SNAPSHOT,
  data: {
    ...FLEET_EXAMPLES['pair.fleet.v1.run.snapshot'].data,
    progress: { done: 0, total: 1, loops: [] },
  },
} as const satisfies FleetEvent<typeof FLEET_V2_SNAPSHOT>
