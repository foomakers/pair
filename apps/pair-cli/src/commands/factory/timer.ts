import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { openReadFile, type FileSystemService } from '@pair/content-ops'
import { acquireRunLock, retainRunLockForChild } from '@pair/workflows/cli'
import type { EngineDefinition } from '../run/engines'
import { timerProblems } from './timer-preflight'

const DEFAULT_INTERVAL = 5
/** The cron of macOS and Debian rejects a longer line. */
const MAX_ENTRY_LENGTH = 998
const TRACKER_TOOLS = ['gh', 'az', 'curl']

type TimerSettings = {
  readonly main: string
  readonly path: string
  readonly cli: string
  readonly log: string
  readonly interval: number
  readonly factory?: string | undefined
}

const marker = (main: string) =>
  `# pair-factory-tick:${createHash('sha256').update(main).digest('hex').slice(0, 12)}`

const unusable = (path: string) => /[\r\n\\]/.test(path)

/** Outside the quotes, `\%` is a percent sign whether or not this cron removes the backslash. */
function quote(value: string): string {
  if (unusable(value))
    throw new Error(`Cron cannot use a path with a line break or backslash: ${value}`)
  return `'${value.replace(/'/g, `'\\''`).replace(/%/g, `'\\%'`)}'`
}

export function timerEntry({ main, path, cli, log, interval, factory }: TimerSettings): string {
  const selected = factory === undefined ? '' : ` --factory ${quote(factory)}`
  return (
    `*/${interval} * * * * cd ${quote(main)} && export USER="$LOGNAME" PATH=${quote(path)} && ` +
    `node ${quote(cli)} factory tick${selected} >> ${quote(log)} 2>&1 ${marker(main)}`
  )
}

/** All the captured directories when they fit in a cron line; the tools' ones always. */
export function fitTimerPath(
  directories: readonly string[],
  required: ReadonlySet<string>,
  entryFor: (path: string) => string,
) {
  const kept = new Set(directories.filter(directory => required.has(directory)))
  const path = () => directories.filter(directory => kept.has(directory)).join(delimiter)
  const fits = () => Buffer.byteLength(entryFor(path())) <= MAX_ENTRY_LENGTH
  if (!fits())
    throw new Error(
      `The timer entry exceeds the ${MAX_ENTRY_LENGTH} characters cron accepts. Use shorter paths for the checkout and tools.`,
    )
  for (const directory of directories) {
    if (kept.has(directory)) continue
    kept.add(directory)
    if (!fits()) kept.delete(directory)
  }
  return { path: path(), omitted: directories.filter(directory => !kept.has(directory)) }
}

const cronEnv = () => ({ ...process.env, LC_ALL: 'C' })

function readCrontab(): string {
  const result = spawnSync('crontab', ['-l'], { env: cronEnv() })
  if (result.error)
    throw new Error(
      'code' in result.error && result.error.code === 'ENOENT'
        ? 'Missing tool: crontab. Install cron, check that `crontab -l` works, then run this command again.'
        : `Cannot run crontab: ${result.error.message}`,
    )
  const { status, stdout, stderr } = result
  const message = stderr.toString().trim()
  // Strict decoding: writing back a replaced byte would change someone else's entry.
  if (status === 0) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
  if (/no crontab for/i.test(message)) return ''
  throw new Error(`Cannot read your crontab: ${message}. Check that \`crontab -l\` works.`)
}

async function writeCrontab(fs: FileSystemService, directory: string, content: string) {
  const staging = fs.mkdtempSync(join(tmpdir(), 'pair-crontab-'))
  let input: Awaited<ReturnType<typeof openReadFile>> | undefined
  try {
    // Stage the whole edit so the writer can finish even if the installer is interrupted.
    try {
      const file = join(staging, 'crontab')
      fs.writeFileSync(file, content)
      input = await openReadFile(file)
    } finally {
      fs.rmSync(staging, { recursive: true, force: true })
    }
    await runCrontabWriter(directory, input.fd)
  } finally {
    await input?.close()
  }
}

async function runCrontabWriter(directory: string, input: number): Promise<void> {
  // Wait for lock publication, then replace the shell so the lock tracks crontab itself.
  const writer = spawn('/bin/sh', ['-c', 'IFS= read -r start && exec crontab - <&3 3<&-'], {
    detached: true,
    env: cronEnv(),
    stdio: ['pipe', 'ignore', 'pipe', input],
  })
  const start = writer.stdin!
  let message = ''
  writer.stderr!.setEncoding('utf8').on('data', (chunk: string) => (message += chunk))
  start.on('error', (error: Error) => (message += error.message))
  const closed = once(writer, 'close')
  if (writer.pid !== undefined) {
    try {
      retainRunLockForChild(directory, writer.pid)
      start.end('start\n')
    } catch (error) {
      start.destroy()
      await closed
      throw error
    }
  }
  const [status] = await closed
  if (status !== 0) throw new Error(`Cannot write your crontab: ${message.trim()}`)
}

async function changeCrontab(
  fs: FileSystemService,
  edit: (crontab: string) => string | undefined,
): Promise<boolean> {
  // All repositories for this account share a crontab, even with different HOME overrides.
  const directory = join(userInfo().homedir, '.pair', 'factory-crontab')
  fs.mkdirSync(directory, { recursive: true })
  for (let attempt = 0; attempt < 100; attempt++) {
    const lock = acquireRunLock(directory)
    if (lock.kind === 'acquired') {
      try {
        const content = edit(readCrontab())
        if (content === undefined) return false
        await writeCrontab(fs, directory, content)
        return true
      } finally {
        lock.release()
      }
    }
    await setTimeout(50)
  }
  throw new Error('Another command is updating your crontab. Run this command again.')
}

const isTimer = (main: string) => (line: string) =>
  !line.startsWith('#') && line.endsWith(marker(main))

// Match the quoted path words emitted by quote(), including escaped apostrophes and percents.
const quotedPath = String.raw`'(?:[^'\\]|'\\['%]')*'`
const tickCommand = new RegExp(
  ` factory tick(?: --factory (${quotedPath}))? >> ${quotedPath} 2>&1 # pair-factory-tick:[0-9a-f]{12}$`,
)

function selectedFactory(entry: string): string | undefined {
  const tick = tickCommand.exec(entry)
  if (tick === null)
    throw new Error(
      'Cannot read the factory from the installed timer. Pass --factory to select one.',
    )
  return tick[1]?.slice(1, -1).replace(/'\\(['%])'/g, '$1')
}

/** This repository's timer in the user's crontab; `interval` is absent when the entry was edited by hand. */
export function installedTimer(main: string, crontab = readCrontab()) {
  const entry = crontab.split('\n').find(isTimer(main))
  if (entry === undefined) return undefined
  const interval = /^\*\/(\d+) /.exec(entry)?.[1]
  return { entry, ...(interval !== undefined && { interval: Number(interval) }) }
}

export function readTimerSettings(
  main: string,
  interval: number | undefined,
  factory: string | undefined,
) {
  const current = installedTimer(main)
  return {
    current,
    interval: interval ?? current?.interval ?? DEFAULT_INTERVAL,
    factory: factory ?? (current === undefined ? undefined : selectedFactory(current.entry)),
  }
}

function withTimer(crontab: string, main: string, entry?: string): string {
  const own = isTimer(main)
  const lines = crontab.split('\n')
  const at = lines.findIndex(own)
  if (at < 0) return `${crontab}${crontab === '' || crontab.endsWith('\n') ? '' : '\n'}${entry}\n`
  const replacement = entry === undefined ? [] : [entry]
  return lines
    .flatMap((line, index) => (index === at ? replacement : own(line) ? [] : [line]))
    .join('\n')
}

/** What a linked worktree provides, addressed in the main checkout: the worktree can be removed. */
function inMainCheckout(path: string, root: string, main: string): string {
  return path.startsWith(root + sep) ? join(main, relative(root, path)) : path
}

function capturedDirectories(fs: FileSystemService, root: string, main: string): string[] {
  const directories = (process.env['PATH'] ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map(directory => inMainCheckout(directory, root, main))
  return [...new Set(directories)].filter(path => !unusable(path) && fs.existsSync(path))
}

function installedCli(fs: FileSystemService, root: string, main: string): string {
  const cli = inMainCheckout(process.argv[1]!, root, main)
  if (!fs.existsSync(cli))
    throw new Error(`pair-cli is missing from the main checkout: ${cli}. Install it there first.`)
  return cli
}

export type InstallRequest = {
  /** The checkout the command runs in: the main one or a linked worktree. */
  readonly root: string
  readonly main: string
  readonly workingArea: string
  readonly scripts: string
  readonly engines: readonly EngineDefinition[]
  readonly factory: string | undefined
}

export async function installTimer(
  fs: FileSystemService,
  request: InstallRequest,
  { current, interval }: ReturnType<typeof readTimerSettings>,
): Promise<number> {
  const { root, main, factory, scripts, engines } = request
  const log = join(request.workingArea, 'automation', 'factory', 'timer.log')
  const cli = installedCli(fs, root, main)
  const directories = capturedDirectories(fs, root, main)
  const tools = ['node', 'git', ...TRACKER_TOOLS, ...engines.map(engine => engine.command)]
  const required = tools.flatMap(
    tool => directories.find(directory => fs.existsSync(join(directory, tool))) ?? [],
  )
  const entryFor = (path: string) => timerEntry({ main, path, cli, log, interval, factory })
  const { path, omitted } = fitTimerPath(directories, new Set(required), entryFor)
  const problems = timerProblems(fs, { main, path, scripts, engines })
  if (problems.length > 0) throw new Error(problems.join('\n'))
  const entry = entryFor(path)

  fs.mkdirSync(dirname(log), { recursive: true })
  await changeCrontab(fs, crontab => {
    if (installedTimer(main, crontab)?.entry !== current?.entry)
      throw new Error(
        'The installed timer changed during preflight. Run the install command again.',
      )
    return entry === current?.entry ? undefined : withTimer(crontab, main, entry)
  })
  report({ main, entry, interval, log, omitted, previous: current?.entry })
  return 0
}

function report(timer: {
  main: string
  entry: string
  interval: number
  log: string
  omitted: readonly string[]
  previous: string | undefined
}): void {
  const { main, entry, interval, log, omitted, previous } = timer
  const outcome =
    previous === undefined ? 'Created' : entry === previous ? 'No change to' : 'Updated'
  console.log(`${outcome} the timer of ${main}`)
  console.log(`Entry: ${entry}`)
  console.log(`Interval: every ${interval} minute${interval === 1 ? '' : 's'}`)
  console.log(`Log: ${log}`)
  if (omitted.length > 0)
    console.log(`Left out of PATH to fit the cron line limit: ${omitted.join(', ')}`)
}

export async function uninstallTimer(fs: FileSystemService, main: string): Promise<number> {
  const removed = await changeCrontab(fs, crontab =>
    installedTimer(main, crontab) === undefined ? undefined : withTimer(crontab, main),
  )
  console.log(removed ? `Removed the timer of ${main}` : `No timer is installed for ${main}`)
  return 0
}
