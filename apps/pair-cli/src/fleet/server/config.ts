export interface HostedAccess {
  readonly mode: 'hosted'
  readonly origin: string
  readonly clientId: string
  readonly clientSecret: string
  readonly sessionKey: Buffer
  readonly hours: number
}

export type ServerAccess = { readonly mode: 'local' } | HostedAccess

function invalid(name: string): never {
  throw new Error(`Invalid or missing PAIR_FLEET_${name}`)
}

function hostedOrigin(value: string): string {
  if (!URL.canParse(value)) invalid('ORIGIN')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.href !== `${url.origin}/`) invalid('ORIGIN')
  return url.origin
}

function sessionHours(hours = '8'): number {
  if (!/^[1-9]\d*$/.test(hours) || !Number.isSafeInteger(Number(hours) * 3_600_000)) {
    invalid('SESSION_HOURS')
  }
  return Number(hours)
}

function hostedAccess(env: NodeJS.ProcessEnv): HostedAccess {
  const key = env['PAIR_FLEET_SESSION_KEY'] ?? ''
  if (!/^[0-9a-f]{64}$/i.test(key)) invalid('SESSION_KEY')
  return {
    mode: 'hosted',
    origin: hostedOrigin(env['PAIR_FLEET_ORIGIN'] ?? ''),
    clientId: env['PAIR_FLEET_CLIENT_ID']?.trim() || invalid('CLIENT_ID'),
    clientSecret: env['PAIR_FLEET_CLIENT_SECRET']?.trim() || invalid('CLIENT_SECRET'),
    sessionKey: Buffer.from(key, 'hex'),
    hours: sessionHours(env['PAIR_FLEET_SESSION_HOURS']),
  }
}

export function serverAccess(
  { mode = 'local', host = '127.0.0.1' }: { mode?: string; host?: string },
  env: NodeJS.ProcessEnv,
): ServerAccess {
  if (host !== '127.0.0.1') throw new Error('--host must be 127.0.0.1')
  if (mode === 'local') return { mode }
  if (mode === 'hosted') return hostedAccess(env)
  throw new Error('--mode must be local or hosted')
}
