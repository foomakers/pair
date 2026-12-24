import type { Server } from 'http'
import type { AddressInfo } from 'net'
import type { FileSystemService } from '@pair/content-ops'
import { createFleetServer, migrate, openDatabase, startRetention } from '../../fleet/server'

export interface FleetCommandConfig {
  readonly command: 'fleet'
  readonly action: 'server'
  readonly db: string
  readonly port: number
  readonly retentionDays: number
}

interface ParseFleetOptions {
  readonly db?: string
  readonly port?: string | number
  readonly retentionDays?: string | number
}

const DEFAULT_PORT = 4790
const DEFAULT_RETENTION_DAYS = 30
const MAX_RETENTION_DAYS = 36_500

export const fleetCommandMetadata = {
  name: 'fleet',
  description: 'Run the Fleet hub that collects workflow runs from your machines',
  usage: 'pair-cli fleet server --db <url> [options]',
  examples: [
    'pair-cli fleet server --db postgres://fleet@127.0.0.1:5432/fleet',
    'pair-cli fleet server --db postgres://fleet@127.0.0.1:5432/fleet --retention-days 7',
  ],
  options: [
    { flags: '<action>', description: 'server' },
    { flags: '--db <url>', description: 'Postgres connection URL (required)' },
    {
      flags: '--port <port>',
      description: `Port on 127.0.0.1 (default: ${DEFAULT_PORT}; 0 picks a free one)`,
    },
    {
      flags: '--retention-days <days>',
      description: `Delete stored events after this many days (default: ${DEFAULT_RETENTION_DAYS})`,
    },
  ],
  notes: [
    'Set PGPASSWORD to keep the database password out of the command line',
    'The hub listens on 127.0.0.1 only and applies pending migrations at startup',
    'Exit code 0: stopped by SIGINT or SIGTERM; 1: startup error',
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

export function parseFleetCommand(
  options: ParseFleetOptions,
  [action]: readonly string[],
): FleetCommandConfig {
  if (action !== 'server') {
    throw new Error(`Unknown fleet action "${action ?? ''}". Expected: pair-cli fleet server`)
  }
  if (!options.db) throw new Error('pair-cli fleet server requires --db <url>')
  return {
    command: 'fleet',
    action,
    db: options.db,
    port: integerOption('--port', options.port ?? DEFAULT_PORT, { min: 0, max: 65_535 }),
    retentionDays: integerOption(
      '--retention-days',
      options.retentionDays ?? DEFAULT_RETENTION_DAYS,
      { min: 1, max: MAX_RETENTION_DAYS },
    ),
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

function stopSignal(): Promise<void> {
  return new Promise(resolve => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve())
  })
}

export async function handleFleetCommand(
  config: FleetCommandConfig,
  fs: FileSystemService,
): Promise<number> {
  const db = openDatabase(config.db)
  try {
    await migrate(db, fs)
    const stopped = stopSignal()
    const server = createFleetServer({ db })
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
