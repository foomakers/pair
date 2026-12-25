import { execFileSync } from 'child_process'
import type { FileSystemService } from '@pair/content-ops'
import { pidIsAlive, takeGuard } from '@pair/workflows/cli'
import { connectionFile } from '../connection'
import type { RunnerUpdate } from './loop'

/** What `fleet start` leaves in `state.json` for `fleet status`. */
export interface RunnerState extends RunnerUpdate {
  readonly hub: string
  readonly runnerId: string
  readonly bootId: string
}

export const fleetFile = (fs: FileSystemService, name: string): string =>
  fs.resolve(connectionFile(fs), '..', name)

/** Parsed content, or undefined without the file. The error never quotes the content. */
export function readJson<T>(fs: FileSystemService, name: string): T | undefined {
  const file = fleetFile(fs, name)
  if (!fs.existsSync(file)) return undefined
  try {
    return JSON.parse(fs.readFileSync(file)) as T
  } catch {
    throw new Error(`${file} is unreadable or invalid`)
  }
}

/** Replaces the file in one step, so a reader never sees half of it. */
export async function writeJson(
  fs: FileSystemService,
  name: string,
  value: unknown,
): Promise<void> {
  const file = fleetFile(fs, name)
  await fs.writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`)
  await fs.rename(`${file}.tmp`, file)
}

export const writeState = (fs: FileSystemService, state: RunnerState): Promise<void> =>
  writeJson(fs, 'state.json', state)

/** The saved state, unless an earlier connection left it: that one says nothing about this one. */
export function savedState(
  fs: FileSystemService,
  hub: string,
  runnerId: string,
): RunnerState | undefined {
  const saved = readJson<RunnerState>(fs, 'state.json')
  return saved?.hub === hub && saved.runnerId === runnerId ? saved : undefined
}

/** Command line of a process, or undefined without a usable `ps`, as on BusyBox and Windows. */
function commandOf(pid: number): string | undefined {
  try {
    return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return undefined
  }
}

/** PID of this machine's Fleet process, or undefined when none runs. */
export function runningPid(fs: FileSystemService, readCommand = commandOf): number | undefined {
  const file = fleetFile(fs, 'fleet.pid')
  const pid = fs.existsSync(file) ? Number(fs.readFileSync(file)) : 0
  if (!Number.isSafeInteger(pid) || pid <= 0 || !pidIsAlive(pid)) return undefined
  // A PID is reused after a crash or a reboot, so the command line has to match too. When it is
  // unknown, trust the PID rather than start a second process.
  const command = readCommand(pid)
  return command === undefined || /\bfleet\b.*\bstart\b/.test(command) ? pid : undefined
}

/** Takes the machine lock, replacing a stale PID, and returns its release. */
export async function lockMachine(fs: FileSystemService): Promise<() => Promise<void>> {
  const file = fleetFile(fs, 'fleet.pid')
  const guard = `${file}.lock`
  const pid = takeGuard(guard) ? runningPid(fs) : 'starting'
  if (pid === 'starting') throw new Error('Another `pair-cli fleet start` is in progress')
  try {
    // PIDs repeat in a container: this process's own one was left by an earlier process.
    if (pid !== undefined && pid !== process.pid) {
      throw new Error(`Fleet is already running (PID ${pid}). See \`pair-cli fleet status\``)
    }
    await fs.writeFile(file, `${process.pid}\n`)
  } finally {
    await fs.rm(guard, { recursive: true, force: true })
  }
  return () => fs.rm(file, { force: true })
}
