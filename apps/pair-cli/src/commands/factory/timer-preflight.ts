import { spawnSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import type { EngineDefinition } from '../run/engines'
import { createExecutableProbe } from '../run/path-probe'

const CHECK_TIMEOUT_MS = 60_000

type Preflight = {
  readonly main: string
  /** The PATH of the timer entry. */
  readonly path: string
  /** Where the tracker adapter is installed. */
  readonly scripts: string
  readonly engines: readonly EngineDefinition[]
}

/** Only what cron and the timer entry set: a login held in a shell variable must fail here. */
function runner({ main, path }: Preflight) {
  const { homedir: HOME, username } = userInfo()
  const env = { HOME, LOGNAME: username, USER: username, SHELL: '/bin/sh', PATH: path }
  return (command: string, args: readonly string[]) => {
    const { status, stdout, stderr, error } = spawnSync(command, args, {
      cwd: main,
      env,
      encoding: 'utf-8',
      timeout: CHECK_TIMEOUT_MS,
    })
    return { ok: status === 0, stdout, detail: error?.message ?? stderr.trim(), error }
  }
}

type Run = ReturnType<typeof runner>

function hostCli(host: string | null) {
  switch (host) {
    case 'github':
      return { tool: 'gh', args: ['repo', 'view', '--json', 'name'], remedy: 'gh auth login' }
    case 'azure-devops':
      return { tool: 'az', args: ['repos', 'list', '--output', 'none'], remedy: 'az devops login' }
    default:
      return undefined
  }
}

function codeHostProblems(run: Run, host: string | null, missing: (tool: string) => string[]) {
  const cli = hostCli(host)
  if (cli === undefined) return []
  const unavailable = missing(cli.tool)
  if (unavailable.length > 0) return unavailable
  if (run(cli.tool, cli.args).ok) return []
  return [
    `Cannot access the code host (${host}) with the timer's environment. Run \`${cli.remedy}\` and check repository access. Cron does not receive this shell's variables.`,
  ]
}

function trackerProblem(run: Run, scripts: string): string | undefined {
  const script = join(scripts, 'workflow-facts.mjs')
  const identity = run('node', [script, 'whoami'])
  let problem = identity.detail
  if (identity.ok) {
    const { login, halt, detail } = JSON.parse(identity.stdout) as Record<string, string>
    if (login) return undefined
    problem = detail ?? halt ?? 'no login returned'
    if (halt === 'not-implemented') {
      const cards = run('node', [script, 'workflow-cards', '', '{"idsOnly":true}'])
      if (cards.ok) return undefined
      problem = cards.detail
    }
  }
  return `The tracker does not respond with the timer's environment: ${problem}\nSign in with the tracker's CLI. Cron does not receive this shell's variables.`
}

function loginProblem(run: Run, engine: EngineDefinition): string | undefined {
  const { login, command, runnerArgs = [] } = engine
  if (login === undefined) {
    console.log(`Login not checked: ${engine.id} has no login status command`)
    return undefined
  }
  const { ok, stdout, detail, error } = run(command, [...runnerArgs, ...login.args])
  const loggedOut = login.loggedOut?.test(stdout + detail) ?? !ok
  if (!loggedOut && error === undefined) return undefined
  return `Missing login: ${engine.id}. Run \`${login.remedy}\`. Cron does not receive this shell's variables.`
}

/** What would stop a tick or its lines under cron, each with its remedy. */
export function timerProblems(fs: FileSystemService, at: Preflight): string[] {
  const available = createExecutableProbe(fs, { PATH: at.path })
  const missing = (tool: string) =>
    available(tool)
      ? []
      : [`Missing tool: ${tool}. Install it and check that \`command -v ${tool}\` finds it.`]
  const base = ['node', 'git'].flatMap(missing)
  if (base.length > 0) return base
  const run = runner(at)
  const hosts = run('node', [join(at.scripts, 'host', 'index.mjs'), 'resolve'])
  if (!hosts.ok) return [`Cannot resolve timer hosts: ${hosts.detail || hosts.stdout.trim()}`]
  const { pmTool, codeHost } = JSON.parse(hosts.stdout) as {
    pmTool: string
    codeHost: string | null
  }
  const trackerTool = pmTool === 'linear' ? 'curl' : hostCli(pmTool)?.tool
  const trackerToolsMissing = trackerTool === undefined ? [] : missing(trackerTool)
  const tracker =
    trackerToolsMissing.length > 0 ? trackerToolsMissing : (trackerProblem(run, at.scripts) ?? [])
  return [
    tracker,
    ...(pmTool === codeHost ? [] : codeHostProblems(run, codeHost, missing)),
    ...at.engines.map(engine =>
      available(engine.command) ? (loginProblem(run, engine) ?? []) : missing(engine.command),
    ),
  ].flat()
}
