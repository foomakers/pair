import { homedir } from 'os'
import type { FileSystemService } from '@pair/content-ops'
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

async function send(hub: string, method: string, path: string, token?: string): Promise<Response> {
  try {
    return await fetch(`${hub}${path}`, {
      method,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      // A redirect could leave HTTPS and take the token with it.
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(`Cannot reach the Fleet hub at ${hub}: ${(error as Error).message}`)
  }
}

/** Sends a request and returns the named non-empty strings of the answer. */
export async function hubRequest<K extends string>(
  { hub, method, path, token }: { hub: string; method: string; path: string; token?: string },
  fields: readonly K[],
): Promise<Record<K, string>> {
  const response = await send(hub, method, path, token)
  const body = ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>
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
