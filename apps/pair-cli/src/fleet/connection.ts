import { homedir } from 'os'
import type { FileSystemService } from '@pair/content-ops'
import {
  validateLogRequest,
  type FleetAcknowledgement,
  type FleetLogRequest,
  type FleetWireEvent,
} from './protocol'
import { isLoopbackHost } from './server/read-api'

const REQUEST_TIMEOUT_MS = 10_000

export interface Connection {
  readonly hub: string
  readonly runnerId: string
  readonly credential: string
}

export const connectionFile = (fs: FileSystemService): string =>
  fs.resolve(homedir(), '.pair/fleet/connection.json')

/** A web URL carrying nothing but origin and path. */
function plainWebUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  const extras = url.username || url.password || url.search || url.hash
  return /^https?:$/.test(url.protocol) && !extras ? url : undefined
}

/** Validated hub URL without trailing slash. Errors never echo the value: it may hold a password. */
export function hubUrl(value: string): string {
  const url = plainWebUrl(value)
  if (!url) throw new Error('--hub must be an http(s) URL without credentials, query or fragment')
  if (url.protocol === 'http:' && !isLoopbackHost(url.host)) {
    throw new Error('--hub must use HTTPS: plain HTTP is allowed for a loopback host only')
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
}

interface HubRequest {
  readonly hub: string
  readonly method: string
  readonly path: string
  readonly token?: string
  readonly body?: string
  readonly signal?: AbortSignal
}

async function send({ hub, method, path, token, body, signal }: HubRequest): Promise<Response> {
  try {
    return await fetch(`${hub}${path}`, {
      method,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      ...(body !== undefined && { body }),
      // A redirect could leave HTTPS and take the token with it.
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(`Cannot reach the Fleet hub at ${hub}: ${(error as Error).message}`)
  }
}

async function answerOf(response: Response): Promise<Record<string, unknown>> {
  return ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>
}

/** Sends a request and returns the named non-empty strings of the answer. */
export async function hubRequest<K extends string>(
  request: HubRequest,
  fields: readonly K[],
): Promise<Record<K, string>> {
  const { hub } = request
  const response = await send(request)
  const body = await answerOf(response)
  if (!response.ok) {
    const reason = /^[a-z-]+$/.test(String(body['error'])) ? body['error'] : response.status
    throw new Error(`The Fleet hub at ${hub} refused the request: ${reason}`, { cause: reason })
  }
  if (!fields.every(field => typeof body[field] === 'string' && body[field])) {
    throw new Error(`Unexpected answer from ${hub}: is it a Fleet hub?`)
  }
  return body as Record<K, string>
}

async function restrict(fs: FileSystemService, path: string, mode: number): Promise<void> {
  await fs.chmod(path, mode)
  if (((await fs.stat(path)).mode & 0o777) !== mode) {
    throw new Error(`cannot set the permissions of ${path} to ${mode.toString(8)}`)
  }
}

/** Owner-only directory, verified before the credential reaches the disk; then owner-only file. */
export async function saveConnection(fs: FileSystemService, connection: Connection): Promise<void> {
  const file = connectionFile(fs)
  const directory = fs.resolve(file, '..')
  await fs.mkdir(directory, { recursive: true })
  await restrict(fs, directory, 0o700)
  try {
    await fs.writeFile(file, `${JSON.stringify(connection, null, 2)}\n`)
    await restrict(fs, file, 0o600)
  } catch (error) {
    await fs.rm(file, { force: true })
    throw error
  }
}

export async function readConnection(fs: FileSystemService): Promise<Connection> {
  try {
    const { hub, runnerId, credential } = JSON.parse(await fs.readFile(connectionFile(fs)))
    if ([hub, runnerId, credential].every(value => typeof value === 'string' && value)) {
      return { hub: hubUrl(hub), runnerId, credential }
    }
  } catch {
    // The cause is dropped on purpose: a JSON parse error quotes the file, credential included.
  }
  throw new Error(`${connectionFile(fs)} is unreadable or invalid`)
}

export async function revokeCredential({ hub, credential: token }: Connection): Promise<void> {
  await hubRequest({ hub, method: 'DELETE', path: '/v1/runners/self', token }, ['runnerId'])
}

const REFUSALS = [
  'unauthorized',
  'boot-active',
  'unsupported-protocol',
  'runner-mismatch',
  'invalid-batch',
] as const

/** The hub refused the events for good: sending them again cannot help. */
export class HubRefusal extends Error {
  constructor(
    readonly reason: (typeof REFUSALS)[number],
    readonly supported: readonly number[] = [],
  ) {
    super(reason)
  }
}

/** Sends one batch and returns the hub cursor and negotiated protocol, when offered. */
export async function sendEvents(
  { hub, credential: token }: Connection,
  events: readonly FleetWireEvent[],
): Promise<FleetAcknowledgement> {
  const body = JSON.stringify(events)
  const response = await send({ hub, method: 'POST', path: '/v1/events', token, body })
  const answer = await answerOf(response)
  const { ackedSeq, protocol } = answer
  if (response.ok && typeof ackedSeq === 'number' && Number.isSafeInteger(ackedSeq)) {
    return { ackedSeq, ...(typeof protocol === 'number' && { protocol }) }
  }
  // Only the hub's own codes are final: a proxy in front of it answers 4xx too.
  const reason = REFUSALS.find(code => !response.ok && code === answer['error'])
  if (reason === undefined) {
    throw new Error(`Unexpected answer from the Fleet hub at ${hub} (HTTP ${response.status})`)
  }
  const { supported } = answer
  throw new HubRefusal(reason, Array.isArray(supported) ? supported.filter(Number.isInteger) : [])
}

export async function pollRequest(
  { hub, credential: token }: Connection,
  stop: AbortSignal,
  wait: number,
): Promise<FleetLogRequest | 'unsupported' | undefined> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(30_000)])
  const response = await send({
    hub,
    token,
    method: 'GET',
    path: `/v1/requests?wait=${wait}`,
    signal,
  })
  if (response.status === 204) return undefined
  if ([401, 403, 404, 405].includes(response.status)) return 'unsupported'
  if (response.ok) {
    const request = validateLogRequest((await answerOf(response))['request'])
    if (request) return request
  }
  throw new Error('Invalid Fleet log request response')
}
