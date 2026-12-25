import { setTimeout as sleep } from 'timers/promises'
import type { FileSystemService } from '@pair/content-ops'
import { pidIsAlive } from '@pair/workflows/cli'
import { runningPid } from '../../fleet/runner/local'

// The runner can spend two 10 s request timeouts before it exits.
const STOP_TIMEOUT_MS = 30_000

/** Ends this machine's Fleet process and waits until it is gone. */
export async function stopRunner(fs: FileSystemService): Promise<number> {
  const pid = runningPid(fs)
  if (pid === undefined) {
    console.log('Fleet is not running')
    return 0
  }
  process.kill(pid, 'SIGTERM')
  for (const deadline = Date.now() + STOP_TIMEOUT_MS; pidIsAlive(pid); await sleep(100)) {
    if (Date.now() > deadline) throw new Error(`Fleet did not stop (PID ${pid})`)
  }
  console.log('Fleet stopped')
  return 0
}
