import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { logger } from '@pair/content-ops'
import type { Pool } from 'pg'
import { MAX_BATCH_BYTES } from '../protocol'
import { authenticate } from './auth'
import type { ServerAccess } from './config'
import { createCode, enroll, revokeSelf } from './enrollment'
import { readBody, Refusal, type Reply } from './http'
import { ingest } from './ingest'
import { pollLogRequest, readStepLog } from './logs'
import { listRepos, listRunners, listRuns, readOverview, readRun, requireLocal } from './read-api'
import { fleetAsset } from './ui'

export interface FleetServerOptions {
  readonly db: Pool
  readonly now?: () => Date
  readonly access?: ServerAccess
}

interface Route {
  readonly method: 'GET' | 'POST' | 'DELETE'
  readonly path: RegExp
  readonly handle: (
    request: IncomingMessage,
    params: readonly string[],
    stop: AbortSignal,
  ) => Promise<Reply>
}

async function health(db: Pool): Promise<Reply> {
  try {
    await db.query('SELECT 1')
    return { status: 200, body: { status: 'ok', db: 'ok' } }
  } catch {
    return { status: 503, body: { status: 'error', db: 'unreachable' } }
  }
}

function read(
  path: RegExp,
  answerRead: (params: readonly string[], query: URLSearchParams) => Promise<Reply>,
): Route {
  return {
    method: 'GET',
    path,
    handle: async (request, params) => {
      requireLocal(request)
      return answerRead(params, queryOf(request))
    },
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
      handle: async (request, [runKey, step], stop) => {
        requireLocal(request)
        const repo = queryOf(request).get('repo')
        return readStepLog(db, runKey!, step!, { now, stop, ...(repo !== null && { repo }) })
      },
    },
  ]
}

function routes(options: Required<FleetServerOptions>): readonly Route[] {
  const { db, now } = options
  return [
    read(/^\/$/, () => fleetAsset('index.html', 'text/html')),
    read(/^\/fleet-sw\.js$/, () => fleetAsset('fleet-sw.js', 'text/javascript')),
    read(/^\/(_next\/static\/(?:[\w-]+\/)*[\w.-]+\.(js|css))$/, ([file, extension]) =>
      fleetAsset(file!, extension === 'js' ? 'text/javascript' : 'text/css'),
    ),
    { method: 'GET', path: /^\/health$/, handle: () => health(db) },
    {
      method: 'POST',
      path: /^\/v1\/events$/,
      handle: async request => {
        const runnerId = await authenticate(db, request.headers.authorization)
        const body = await readBody(request, MAX_BATCH_BYTES)
        return { status: 200, body: await ingest(db, { runnerId, body, receivedAt: now() }) }
      },
    },
    {
      method: 'POST',
      path: /^\/v1\/enroll-codes$/,
      handle: async request => {
        requireLocal(request)
        return createCode(db, now())
      },
    },
    {
      method: 'POST',
      path: /^\/v1\/enroll$/,
      handle: ({ headers }) => enroll(db, headers.authorization, now()),
    },
    {
      method: 'DELETE',
      path: /^\/v1\/runners\/self$/,
      handle: ({ headers }) => revokeSelf(db, headers.authorization, now()),
    },
    ...logRoutes(options),
    read(/^\/v1\/runners$/, () => listRunners(db, now())),
    read(/^\/v1\/repos$/, () => listRepos(db, now())),
    read(/^\/v1\/repos\/([^/]+)\/overview$/, ([repo], query) =>
      readOverview(db, repo!, query.get('period'), now()),
    ),
    read(/^\/v1\/repos\/([^/]+)\/runs$/, ([repo]) => listRuns(db, repo!)),
    read(/^\/v1\/repos\/([^/]+)\/runs\/([^/]+)$/, ([repo, key]) => readRun(db, repo!, key!)),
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

function queryOf(request: IncomingMessage): URLSearchParams {
  return new URLSearchParams(request.url?.split('?').slice(1).join('?'))
}

async function answer(
  table: readonly Route[],
  request: IncomingMessage,
  stop: AbortSignal,
): Promise<Reply> {
  const path = (request.url ?? '/').split('?')[0]!
  const matches = table.filter(route => route.path.test(path))
  if (matches.length === 0) return { status: 404, body: { error: 'not-found' } }
  const route = matches.find(({ method }) => method === request.method)
  if (route === undefined) return { status: 405, body: { error: 'method-not-allowed' } }
  return route.handle(request, route.path.exec(path)!.slice(1).map(decode), stop)
}

function send(response: ServerResponse, reply: Reply): void {
  const asset = 'contentType' in reply
  response.writeHead(reply.status, {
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
  const table = routes({ db, now, access })
  return createServer((request, response) => {
    const controller = new AbortController()
    response.once('close', () => controller.abort())
    answer(table, request, controller.signal).then(
      reply => send(response, reply),
      (error: Error) => send(response, failure(error)),
    )
  })
}
