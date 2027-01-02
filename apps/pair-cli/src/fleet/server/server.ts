import { createServer, type Server, type ServerResponse } from 'http'
import { logger } from '@pair/content-ops'
import type { Pool } from 'pg'
import { MAX_BATCH_BYTES } from '../protocol'
import { authenticate } from './auth'
import { requireGrant, requireUser } from './auth/guard'
import { authRoutes, expiredSession } from './auth/routes'
import type { ServerAccess } from './config'
import { createCode, enroll, revokeSelf } from './enrollment'
import { grantRoutes, identity } from './grants/routes'
import { queryOf, readBody, Refusal, type FleetRequest, type Reply, type Route } from './http'
import { ingest } from './ingest'
import { pollLogRequest, readStepLog } from './logs'
import { listRepos, listRunners, listRuns, readOverview, readRun } from './read-api'
import { fleetAsset } from './ui'

export interface FleetServerOptions {
  readonly db: Pool
  readonly now?: () => Date
  readonly access?: ServerAccess
}

async function health(db: Pool): Promise<Reply> {
  try {
    await db.query('SELECT 1')
    return { status: 200, body: { status: 'ok', db: 'ok' } }
  } catch {
    return { status: 503, body: { status: 'error', db: 'unreachable' } }
  }
}

function repoRead(
  path: RegExp,
  answerRead: (params: readonly string[], query: URLSearchParams) => Promise<Reply>,
): Route {
  return {
    method: 'GET',
    access: 'repo',
    grant: 'view',
    path,
    handle: (request, params) => answerRead(params, queryOf(request)),
  }
}

function decode(param: string): string {
  try {
    return decodeURIComponent(param)
  } catch {
    throw new Refusal(400, { error: 'invalid-path' })
  }
}

function logRoutes({ db, now }: Required<FleetServerOptions>): readonly Route[] {
  return [
    {
      method: 'GET',
      path: /^\/v1\/requests$/,
      access: 'runner',
      handle: async (request, _, stop) => {
        const runnerId = await authenticate(db, request.headers.authorization)
        const wait = queryOf(request).get('wait') ?? '0'
        if (!/^(?:[0-9]|1[0-9]|2[0-5])$/.test(wait)) {
          throw new Refusal(400, { error: 'invalid-wait' })
        }
        return pollLogRequest(db, runnerId, Number(wait), stop)
      },
    },
    {
      method: 'GET',
      path: /^\/v1\/runs\/([^/]+)\/steps\/([^/]+)\/log$/,
      access: 'repo-query',
      grant: 'transcript',
      handle: async (request, [runKey, step], stop) => {
        return readStepLog(db, runKey!, step!, { now, stop, query: queryOf(request) })
      },
    },
  ]
}

const uiRoutes: readonly Route[] = [
  {
    method: 'GET',
    access: 'session',
    path: /^\/(?:run)?$/,
    handle: () => fleetAsset('index.html', 'text/html'),
  },
  {
    method: 'GET',
    access: 'session',
    path: /^\/fleet-sw\.js$/,
    handle: () => fleetAsset('fleet-sw.js', 'text/javascript'),
  },
  {
    method: 'GET',
    access: 'session',
    path: /^\/(_next\/static\/(?:[\w-]+\/)*[\w.-]+\.(js|css))$/,
    handle: (_, [file, extension]) =>
      fleetAsset(file!, extension === 'js' ? 'text/javascript' : 'text/css'),
  },
]

export function routes(options: Required<FleetServerOptions>): readonly Route[] {
  const { db, now, access } = options
  return [
    ...(access.mode === 'hosted' ? authRoutes(db, access, now) : []),
    ...uiRoutes,
    ...grantRoutes(db),
    { method: 'GET', access: 'public', path: /^\/health$/, handle: () => health(db) },
    {
      method: 'GET',
      access: 'identity',
      path: /^\/v1\/me$/,
      handle: request => identity(db, request.user!),
    },
    {
      method: 'POST',
      path: /^\/v1\/events$/,
      access: 'runner',
      handle: async request => {
        const runnerId = await authenticate(db, request.headers.authorization)
        const body = await readBody(request, MAX_BATCH_BYTES)
        return { status: 200, body: await ingest(db, { runnerId, body, receivedAt: now() }) }
      },
    },
    { method: 'POST', path: /^\/v1\/enroll-codes$/, handle: () => createCode(db, now()) },
    {
      method: 'POST',
      path: /^\/v1\/enroll$/,
      access: 'runner',
      handle: ({ headers }) => enroll(db, headers.authorization, now()),
    },
    {
      method: 'DELETE',
      path: /^\/v1\/runners\/self$/,
      access: 'runner',
      handle: ({ headers }) => revokeSelf(db, headers.authorization, now()),
    },
    ...logRoutes(options),
    ...readRoutes(db, now),
  ]
}

function readRoutes(db: Pool, now: () => Date): readonly Route[] {
  return [
    { method: 'GET', path: /^\/v1\/runners$/, handle: () => listRunners(db, now()) },
    {
      method: 'GET',
      access: 'identity',
      path: /^\/v1\/repos$/,
      handle: request => listRepos(db, now(), request.user!),
    },
    repoRead(/^\/v1\/repos\/([^/]+)\/overview$/, ([repo], query) =>
      readOverview(db, repo!, query.get('period'), now()),
    ),
    repoRead(/^\/v1\/repos\/([^/]+)\/runs$/, ([repo]) => listRuns(db, repo!)),
    repoRead(/^\/v1\/repos\/([^/]+)\/runs\/([^/]+)$/, ([repo, key], query) =>
      readRun(db, repo!, key!, query.get('instance')),
    ),
  ]
}

function failure(error: Error & { code?: unknown }): Reply {
  if (error instanceof Refusal) return error
  // SQLSTATE 54000: an identifier too long to index. Retrying cannot help.
  if (error.code === '54000') {
    return { status: 400, body: { error: 'invalid-batch', message: 'identifier too long' } }
  }
  // Anything else is retryable for the runner: nothing was committed.
  logger.error(`Fleet request failed: ${error.message}`)
  return { status: 503, body: { error: 'unavailable' } }
}

function unauthorized(path: string): Reply {
  if (path === '/auth/logout') return expiredSession()
  return path === '/' || path === '/run'
    ? { status: 302, headers: { location: '/auth/login' }, body: {} }
    : { status: 401, body: { error: 'unauthorized' } }
}

async function answer(
  table: readonly Route[],
  options: Required<FleetServerOptions>,
  request: FleetRequest,
  stop: AbortSignal,
): Promise<Reply> {
  const path = (request.url ?? '/').split('?')[0]!
  const matches = table.filter(route => route.path.test(path))
  if (matches.length === 0) return { status: 404, body: { error: 'not-found' } }
  const route = matches.find(({ method }) => method === request.method)
  if (route === undefined) return { status: 405, body: { error: 'method-not-allowed' } }
  if (route.access !== 'public' && route.access !== 'runner') {
    const user = await requireUser(request, route, options)
    if (!user) return unauthorized(path)
    request.user = user
  }
  const params = route.path.exec(path)!.slice(1).map(decode)
  if (route.grant) {
    const repo = route.access === 'repo-query' ? queryOf(request).get('repo') : params[0]
    await requireGrant(options.db, request.user!, repo ?? '', route.grant)
  }
  return route.handle(request, params, stop)
}

function send(response: ServerResponse, reply: Reply): void {
  const asset = 'contentType' in reply
  response.writeHead(reply.status, {
    ...reply.headers,
    'content-type': asset ? reply.contentType : 'application/json',
    'cache-control': 'no-store',
  })
  response.end(asset ? reply.body : JSON.stringify(reply.body))
}

/** The Fleet hub API. The caller listens and owns the database pool. */
export function createFleetServer({
  db,
  now = () => new Date(),
  access = { mode: 'local' },
}: FleetServerOptions): Server {
  const options = { db, now, access }
  const table = routes(options)
  return createServer((request, response) => {
    const controller = new AbortController()
    response.once('close', () => controller.abort())
    answer(table, options, request, controller.signal).then(
      reply => send(response, reply),
      (error: Error) => send(response, failure(error)),
    )
  })
}
