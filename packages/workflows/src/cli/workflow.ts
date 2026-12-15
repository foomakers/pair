import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { kinds, schemas } from '../describe'
import type { Usage } from '../telemetry'
import { diagnosticMain, sessionMain } from '../worktree/session'
import {
  nextSession,
  openSession,
  recordSession,
  renewSession,
  sessionRun,
  stopSession,
} from './session'
import { isSafeText, workflowDefinition, workflowList, type Project } from './session-project'
import { validateWorkflow } from './workflow-diagnostics'
import { telemetryCommand } from './telemetry-command'
import { checkSeal } from '../seal'
import { selectCards } from './workflow-select'

const diagnostics = {
  list: { count: 0, flags: [] },
  expand: { count: 1, flags: [] },
  validate: { count: 1, flags: ['engine', 'config'] },
}

const commands = {
  schema: { count: 0, flags: [] },
  kinds: { count: 0, flags: [] },
  'seal-check': { count: 1, flags: [] },
  ...diagnostics,
  select: {
    count: 1,
    flags: ['root', 'card', 'engine', 'config', 'status', 'parallel', 'no-resume'],
  },
  start: { count: 1, flags: ['card', 'engine', 'config', 'host', 'restart'] },
  resume: { count: 1, flags: ['engine', 'host'] },
  next: { count: 1, flags: ['lease', 'answer', 'fallback-handoff'] },
  record: { count: 2, flags: ['lease', 'result', 'model', 'attempt', 'usage', 'session-id'] },
  renew: { count: 1, flags: ['lease'] },
  stop: { count: 1, flags: ['lease'] },
}

const options = {
  card: { type: 'string' },
  root: { type: 'string' },
  status: { type: 'string' },
  parallel: { type: 'string' },
  'no-resume': { type: 'boolean' },
  engine: { type: 'string' },
  host: { type: 'string' },
  config: { type: 'string' },
  lease: { type: 'string' },
  answer: { type: 'string' },
  'fallback-handoff': { type: 'boolean' },
  restart: { type: 'boolean' },
  result: { type: 'string' },
  model: { type: 'string' },
  attempt: { type: 'string' },
  usage: { type: 'string' },
  'session-id': { type: 'string' },
} as const

type Options = Partial<
  Record<Exclude<keyof typeof options, 'fallback-handoff' | 'restart' | 'no-resume'>, string>
> & {
  'fallback-handoff'?: boolean
  restart?: boolean
  'no-resume'?: boolean
}

type Command = keyof typeof commands
const isCommand = (value: string): value is Command => Object.hasOwn(commands, value)
const isDiagnostic = (command: Command): command is keyof typeof diagnostics =>
  Object.hasOwn(diagnostics, command)

function required(flag: string, value: string | undefined): string {
  if (value === undefined || value.trim() === '') throw new Error(`--${flag} is required`)
  return value
}

function hostOf(value: string | undefined): 'claude-workflow' | undefined {
  if (value === undefined || value === 'claude-workflow') return value
  throw new Error('--host must be claude-workflow')
}

function attemptNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const attempt = Number(value)
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(attempt))
    throw new Error('--attempt must be a positive integer')
  return attempt
}

const isTokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function usageOf(value: string | undefined): Usage | undefined {
  if (value === undefined) return undefined
  const invalid = new Error(
    '--usage must be a JSON object with non-negative integer read, cached and written counts',
  )
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw invalid
  }
  if (parsed === null || typeof parsed !== 'object' || Object.keys(parsed).length !== 3)
    throw invalid
  const { read, cached, written } = parsed as Partial<Record<keyof Usage, unknown>>
  if (!isTokenCount(read) || !isTokenCount(cached) || !isTokenCount(written)) throw invalid
  return { read, cached, written }
}

function operate(
  command: 'next' | 'record' | 'renew' | 'stop',
  project: Project,
  [target = '', step = '']: string[],
  values: Options,
) {
  const run = sessionRun(project.main, target)
  const lease = required('lease', values.lease)
  if (command === 'next')
    return nextSession(project, run, lease, {
      answer: values.answer,
      fallbackHandoff: values['fallback-handoff'],
    })
  if (command === 'renew') return renewSession(project.main, run, lease)
  if (command === 'stop') return stopSession(project.main, run, lease)
  const sessionId = values['session-id']
  if (sessionId !== undefined && (sessionId.trim() === '' || !isSafeText(sessionId)))
    throw new Error('--session-id must be a usable session handle')
  return recordSession(project, run, lease, {
    step,
    file: required('result', values.result),
    model: values.model,
    attempt: attemptNumber(values.attempt),
    usage: usageOf(values.usage),
    sessionId,
  })
}

function parseCommand(command: string, args: string[]) {
  if (!isCommand(command))
    throw new Error(`Usage: node workflow.mjs ${Object.keys(commands).join('|')}`)

  const { values, positionals } = parseArgs({ args, allowPositionals: true, options })
  const spec = commands[command]
  const allowed: readonly string[] = spec.flags
  if (
    positionals.length !== spec.count ||
    Object.keys(values).some(flag => !allowed.includes(flag))
  )
    throw new Error(`invalid arguments for ${command}`)
  return { command, positionals, values }
}

function inspect(
  command: keyof typeof diagnostics,
  project: Project,
  target: string,
  values: Options,
) {
  if (command === 'list') return workflowList(project)
  if (command === 'expand') return workflowDefinition(project, target).workflow
  return validateWorkflow(project, target, values)
}

/** Gate of fix-tdd (#711): fails naming the sealed test file that changed. */
function sealGate(cwd: string, sealPath: string) {
  const sealFile = resolve(cwd, sealPath)
  const verdict = checkSeal(
    existsSync(sealFile) ? readFileSync(sealFile, 'utf8') : undefined,
    file => {
      const path = resolve(cwd, file)
      return existsSync(path) ? readFileSync(path) : undefined
    },
  )
  if (verdict.status === 'ok') return verdict
  if (verdict.status === 'modified') throw new Error(`seal modified: ${verdict.file}`)
  throw new Error(`${verdict.status}${'reason' in verdict ? `: ${verdict.reason}` : ''}`)
}

const standaloneCommands = {
  schema: () => schemas(),
  kinds: () => kinds(),
  'seal-check': (target: string) => sealGate(process.cwd(), target),
}
type Standalone = keyof typeof standaloneCommands
const isStandalone = (command: Command): command is Standalone =>
  Object.hasOwn(standaloneCommands, command)

async function main([name = '', ...args]: string[]) {
  if (name === 'telemetry') return telemetryCommand(args)
  const { command, positionals, values } = parseCommand(name, args)
  if (isStandalone(command)) return standaloneCommands[command](positionals[0] ?? '')
  const [target = ''] = positionals
  const cwd = process.cwd()
  const scriptDir = dirname(resolve(process.argv[1] ?? ''))
  if (isDiagnostic(command))
    return inspect(command, { cwd, main: diagnosticMain(cwd), scriptDir }, target, values)
  const project = { cwd, main: sessionMain(cwd), scriptDir }
  if (command === 'select') {
    if (values.card !== undefined) throw new Error('--root cannot be combined with --card')
    const parallel = values.parallel === undefined ? undefined : Number(values.parallel)
    if (parallel !== undefined && !(Number.isInteger(parallel) && parallel > 0))
      throw new Error('--parallel must be a positive integer')
    return selectCards(project, {
      workflow: target,
      root: required('root', values.root),
      engine: required('engine', values.engine),
      config: values.config,
      status: values.status,
      parallel,
      noResume: values['no-resume'],
    })
  }
  if (command === 'start')
    return openSession(project, {
      workflow: target,
      card: required('card', values.card),
      engine: required('engine', values.engine),
      config: values.config,
      restart: values.restart,
      host: hostOf(values.host),
    })
  if (command === 'resume')
    return openSession(project, {
      runId: target,
      engine: required('engine', values.engine),
      host: hostOf(values.host),
    })

  return operate(command, project, positionals, values)
}

void main(process.argv.slice(2))
  .then(result => process.stdout.write(`${JSON.stringify(result)}\n`))
  .catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`,
    )
    process.exitCode = 1
  })
