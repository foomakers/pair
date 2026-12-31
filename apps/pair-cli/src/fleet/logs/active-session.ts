import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import { readState, writeAtomic, type RunStateFile } from '@pair/workflows'
import { isRecord } from '../protocol/validate'

const sessionFile = (dir: string, step: string) =>
  join(dir, `fleet-session-${encodeURIComponent(step)}.json`)

/** Available during execution, before the workflow host records the settled result. */
export async function rememberClaudeSession(
  fs: FileSystemService,
  dir: string,
  step: string,
  sessionId: string,
) {
  try {
    const state = readState({ files: fs, dir })
    const execution = state?.steps[step]
    if (execution?.state !== 'running') return
    await writeAtomic(
      fs,
      sessionFile(dir, step),
      JSON.stringify({
        instanceId: state?.instanceId ?? 'legacy',
        attempt: execution.executions ?? 1,
        round: execution.round,
        sessionId,
      }),
    )
  } catch {
    // Fleet observation cannot change the outcome of a workflow step.
  }
}

function boundSession(value: unknown, state: RunStateFile, step: string): string | undefined {
  if (!isRecord(value) || value['instanceId'] !== (state.instanceId ?? 'legacy')) return undefined
  const execution = state.steps[step]
  if (value['attempt'] !== (execution?.executions ?? 1) || value['round'] !== execution?.round)
    return undefined
  return typeof value['sessionId'] === 'string' ? value['sessionId'] : undefined
}

export function activeSession(
  fs: FileSystemService,
  dir: string,
  { state, step, since }: { state: RunStateFile; step: string; since?: number },
): string | undefined {
  try {
    const path = sessionFile(dir, step)
    if (fs.realpathSync(path) !== path) return undefined
    if (since !== undefined && fs.statSync(path).mtimeMs < since) return undefined
    return boundSession(JSON.parse(fs.readFileSync(path)), state, step)
  } catch {
    return undefined
  }
}
