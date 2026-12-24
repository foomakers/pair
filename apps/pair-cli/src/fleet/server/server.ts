import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { logger } from '@pair/content-ops'
import type { Pool } from 'pg'

export interface FleetServerOptions {
  readonly db: Pool
  readonly now?: () => Date
}

interface Reply {
  readonly status: number
  readonly body: object
}

interface Route {
  readonly method: 'GET' | 'POST'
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

function routes({ db }: Required<FleetServerOptions>): readonly Route[] {
  return [{ method: 'GET', path: /^\/health$/, handle: () => health(db) }]
}

async function answer(table: readonly Route[], request: IncomingMessage): Promise<Reply> {
  const path = (request.url ?? '/').split('?')[0]!
  const matches = table.filter(route => route.path.test(path))
  if (matches.length === 0) return { status: 404, body: { error: 'not-found' } }
  const route = matches.find(({ method }) => method === request.method)
  if (route === undefined) return { status: 405, body: { error: 'method-not-allowed' } }
  return route.handle(request, route.path.exec(path)!.slice(1))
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
      (error: Error) => {
        // Every failure left here is retryable for the runner: nothing was committed.
        logger.error(`Fleet request failed: ${error.message}`)
        send(response, { status: 503, body: { error: 'unavailable' } })
      },
    )
  })
}
