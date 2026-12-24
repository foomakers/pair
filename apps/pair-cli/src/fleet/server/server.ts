import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { logger } from '@pair/content-ops'
import type { Pool } from 'pg'
import { MAX_BATCH_BYTES } from '../protocol'
import { authenticate } from './auth'
import { createCode, enroll, revokeSelf } from './enrollment'
import { readBody, Refusal, type Reply } from './http'
import { ingest } from './ingest'
import { listRunners, listRuns, readRun, requireLocal } from './read-api'

export interface FleetServerOptions {
  readonly db: Pool
  readonly now?: () => Date
}

interface Route {
  readonly method: 'GET' | 'POST' | 'DELETE'
  readonly path: RegExp
  readonly handle: (request: IncomingMessage, params: readonly string[]) => Promise<Reply>
}

async function health(db: Pool): Promise<Reply> {
  try {
    await db.query('SELECT 1')
    return { status: 200, body: { status: 'ok', db: 'ok' } }
  } catch {
    return { status: 503, body: { status: 'error', db: 'unreachable' } }
  }
}

function read(path: RegExp, answerRead: (params: readonly string[]) => Promise<Reply>): Route {
  return {
    method: 'GET',
    path,
    handle: async (request, params) => {
      requireLocal(request)
      return answerRead(params)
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

function routes({ db, now }: Required<FleetServerOptions>): readonly Route[] {
  return [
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
    read(/^\/v1\/runners$/, () => listRunners(db, now())),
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

async function answer(table: readonly Route[], request: IncomingMessage): Promise<Reply> {
  const path = (request.url ?? '/').split('?')[0]!
  const matches = table.filter(route => route.path.test(path))
  if (matches.length === 0) return { status: 404, body: { error: 'not-found' } }
  const route = matches.find(({ method }) => method === request.method)
  if (route === undefined) return { status: 405, body: { error: 'method-not-allowed' } }
  return route.handle(request, route.path.exec(path)!.slice(1).map(decode))
}

function send(response: ServerResponse, { status, body }: Reply): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

/** The Fleet hub API. The caller listens and owns the database pool. */
export function createFleetServer({ db, now = () => new Date() }: FleetServerOptions): Server {
  const table = routes({ db, now })
  return createServer((request, response) => {
    answer(table, request).then(
      reply => send(response, reply),
      (error: Error) => send(response, failure(error)),
    )
  })
}
