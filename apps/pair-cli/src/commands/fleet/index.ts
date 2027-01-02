import type { Server } from 'http'
import type { AddressInfo } from 'net'
import type { FileSystemService } from '@pair/content-ops'
import { hubUrl } from '../../fleet/connection'
import { runningPid } from '../../fleet/runner/local'
import { createFleetServer, migrate, openDatabase, startRetention } from '../../fleet/server'
import { serverAccess } from '../../fleet/server/config'
import { connectRunner, createEnrollCode, leaveHub } from './enrollment'
import { startRunner } from './start'
import { showStatus } from './status'
import { stopRunner } from './stop'

interface FleetServerConfig {
  readonly command: 'fleet'
  readonly action: 'server'
  readonly db: string
  readonly mode: string
  readonly host: string
  readonly port: number
  readonly retentionDays: number
}

export type FleetCommandConfig =
  | FleetServerConfig
  | { readonly command: 'fleet'; readonly action: 'code'; readonly port: number }
  | {
      readonly command: 'fleet'
      readonly action: 'connect'
      readonly hub: string
      readonly code: string
    }
  | { readonly command: 'fleet'; readonly action: 'leave' }
  | { readonly command: 'fleet'; readonly action: 'start'; readonly repo: string }
  | { readonly command: 'fleet'; readonly action: 'stop' }
  | { readonly command: 'fleet'; readonly action: 'status'; readonly json: boolean }

interface ParseFleetOptions {
  readonly db?: string
  readonly mode?: string
  readonly host?: string
  readonly port?: string | number
  readonly retentionDays?: string | number
  readonly hub?: string
  readonly code?: string
  readonly repo?: string
  readonly json?: boolean
}

const DEFAULT_PORT = 4790
const DEFAULT_RETENTION_DAYS = 30
const MAX_RETENTION_DAYS = 36_500

export const fleetCommandMetadata = {
  name: 'fleet',
  description: 'Run the Fleet hub that collects workflow runs and connect your machines to it',
  usage: 'pair-cli fleet <server|code|connect|leave|start|stop|status> [options]',
  examples: [
    'pair-cli fleet server --db postgres://fleet@127.0.0.1:5432/fleet',
    'pair-cli fleet server --db postgres://fleet@127.0.0.1:5432/fleet --retention-days 7',
    'pair-cli fleet code',
    'pair-cli fleet connect --hub https://fleet.example.com --code ABCD2345',
    'pair-cli fleet leave',
    'pair-cli fleet start',
    'pair-cli fleet start --repo ../my-project',
    'pair-cli fleet status --json',
    'pair-cli fleet stop',
  ],
  options: [
    { flags: '<action>', description: 'server, code, connect, leave, start, stop or status' },
    { flags: '--db <url>', description: 'server: Postgres connection URL (required)' },
    { flags: '--mode <mode>', description: 'server: local (default) or hosted with GitHub login' },
    { flags: '--host <host>', description: 'server: only 127.0.0.1 is allowed' },
    {
      flags: '--port <port>',
      description: `server, code: hub port on 127.0.0.1 (default: ${DEFAULT_PORT}; server: 0 picks a free one)`,
    },
    {
      flags: '--retention-days <days>',
      description: `server: delete stored events after this many days (default: ${DEFAULT_RETENTION_DAYS})`,
    },
    {
      flags: '--hub <url>',
      description: 'connect: hub URL (required; HTTPS, or HTTP to a loopback host)',
    },
    { flags: '--code <code>', description: 'connect: one-time code from `fleet code` (required)' },
    { flags: '--repo <path>', description: 'start: git repository to follow (default: .)' },
    { flags: '--json', description: 'status: print JSON' },
  ],
  notes: [
    'Set PGPASSWORD to keep the database password out of the command line',
    'The hub listens on 127.0.0.1 only and applies pending migrations at startup',
    'Run `code` on the hub machine; the code works once, within 10 minutes',
    '`connect` stores the runner credential in ~/.pair/fleet/connection.json, owner-only',
    '`leave` revokes the credential and removes that file, even if the hub cannot confirm',
    '`start` keeps the machine online from the foreground; one process per machine',
    '`stop` ends that process and waits up to 30 seconds; `status` reads local files only',
    'Exit code 0: success, `stop` with nothing running, or server or start stopped by SIGINT or SIGTERM; 1: error',
  ],
} as const

function integerOption(
  flag: string,
  value: string | number,
  { min, max }: { min: number; max: number },
): number {
  const number = /^\d+$/.test(String(value)) ? Number(value) : NaN
  if (number >= min && number <= max) return number
  throw new Error(`${flag} must be an integer from ${min} to ${max}, got "${value}"`)
}

const portOption = (value: string | number | undefined, min: number) =>
  integerOption('--port', value ?? DEFAULT_PORT, { min, max: 65_535 })

function parseServer(options: ParseFleetOptions): FleetServerConfig {
  if (!options.db) throw new Error('pair-cli fleet server requires --db <url>')
  return {
    command: 'fleet',
    action: 'server',
    db: options.db,
    mode: options.mode ?? 'local',
    host: options.host ?? '127.0.0.1',
    port: portOption(options.port, 0),
    retentionDays: integerOption(
      '--retention-days',
      options.retentionDays ?? DEFAULT_RETENTION_DAYS,
      { min: 1, max: MAX_RETENTION_DAYS },
    ),
  }
}

function parseConnect({ hub, code }: ParseFleetOptions): FleetCommandConfig {
  if (!hub) throw new Error('pair-cli fleet connect requires --hub <url>')
  const url = hubUrl(hub)
  if (!code) throw new Error('pair-cli fleet connect requires --code <code>')
  return { command: 'fleet', action: 'connect', hub: url, code }
}

export function parseFleetCommand(
  options: ParseFleetOptions,
  [action]: readonly string[],
): FleetCommandConfig {
  switch (action) {
    case 'server':
      return parseServer(options)
    case 'code':
      return { command: 'fleet', action, port: portOption(options.port, 1) }
    case 'connect':
      return parseConnect(options)
    case 'leave':
    case 'stop':
      return { command: 'fleet', action }
    case 'start':
      return { command: 'fleet', action, repo: options.repo ?? '.' }
    case 'status':
      return { command: 'fleet', action, json: Boolean(options.json) }
    default:
      throw new Error(
        `Unknown fleet action "${action ?? ''}". Expected: pair-cli fleet server|code|connect|leave|start|stop|status`,
      )
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

function stopSignal(): AbortSignal {
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort())
  return stop.signal
}

async function runServer(config: FleetServerConfig, fs: FileSystemService): Promise<number> {
  const access = serverAccess(config, process.env)
  const db = openDatabase(config.db)
  try {
    await migrate(db, fs)
    const stop = stopSignal()
    const stopped = new Promise(resolve => stop.addEventListener('abort', resolve))
    const server = createFleetServer({ db, access })
    const port = await listen(server, config.port)
    const stopRetention = startRetention(db, config.retentionDays)
    console.log(`Fleet hub listening on http://127.0.0.1:${port}`)
    await stopped
    stopRetention()
    await new Promise(resolve => server.close(resolve))
    return 0
  } finally {
    await db.end()
  }
}

export async function handleFleetCommand(
  config: FleetCommandConfig,
  fs: FileSystemService,
  { version = 'unknown' }: { version?: string } = {},
): Promise<number> {
  switch (config.action) {
    case 'server':
      return runServer(config, fs)
    case 'code':
      return createEnrollCode(config.port)
    case 'connect':
      return connectRunner(fs, config.hub, config.code)
    case 'leave':
      return leaveHub(fs)
    case 'start':
      return startRunner(fs, { repo: config.repo, version, stop: stopSignal() })
    case 'stop':
      return stopRunner(fs)
    case 'status':
      return showStatus(fs, { json: config.json, pid: runningPid(fs) })
  }
}
