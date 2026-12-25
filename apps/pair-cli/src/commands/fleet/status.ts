import type { FileSystemService } from '@pair/content-ops'
import { readJson, type RunnerState } from '../../fleet/runner/local'
import { readRepos } from '../../fleet/runner/repos'
import { requireConnection } from './start'

const LIVE: readonly RunnerState['status'][] = ['starting', 'online', 'degraded']

/** The saved state, unless an earlier connection left it: that one says nothing about this one. */
function savedState(fs: FileSystemService, hub: string, runnerId: string): RunnerState | undefined {
  const saved = readJson<RunnerState>(fs, 'state.json')
  return saved?.hub === hub && saved.runnerId === runnerId ? saved : undefined
}

function outcome(state: RunnerState | undefined, pid: number | undefined) {
  if (!state) return { status: 'stopped', detail: null }
  if (pid === undefined && LIVE.includes(state.status)) {
    return { status: 'stopped', detail: 'the process ended unexpectedly' }
  }
  return { status: state.status, detail: state.detail ?? null }
}

async function statusOf(fs: FileSystemService, pid: number | undefined) {
  const { hub, runnerId } = await requireConnection(fs)
  const state = savedState(fs, hub, runnerId)
  return {
    hub,
    runnerId,
    bootId: state?.bootId ?? null,
    pid: pid ?? null,
    ...outcome(state, pid),
    lastAck: state?.lastAck ?? null,
    // No outbox exists yet, so nothing can be waiting in it.
    outbox: 0,
    repos: readRepos(fs),
  }
}

function describeStatus(shown: Awaited<ReturnType<typeof statusOf>>): string {
  const { hub, runnerId, bootId, pid, status, detail, lastAck, outbox, repos } = shown
  return [
    `Hub: ${hub}`,
    `Runner: ${runnerId}`,
    `Boot: ${bootId ?? '-'}`,
    `PID: ${pid ?? '-'}`,
    `Status: ${status}${detail === null ? '' : ` (${detail})`}`,
    `Last ack: ${lastAck ? `${lastAck.seq} at ${lastAck.at}` : '-'}`,
    `Outbox: ${outbox}`,
    'Repositories:',
    ...repos.map(({ repo, path }) => `  ${repo}  ${path}`),
  ].join('\n')
}

export async function showStatus(
  fs: FileSystemService,
  { json, pid }: { json: boolean; pid?: number | undefined },
): Promise<number> {
  const shown = await statusOf(fs, pid)
  console.log(json ? JSON.stringify(shown, null, 2) : describeStatus(shown))
  return 0
}
