import type { IncomingMessage, OutgoingHttpHeaders } from 'http'
import type { Grant } from './grants/can'

export type Reply = {
  readonly status: number
  readonly headers?: OutgoingHttpHeaders
} & ({ readonly body: object } | { readonly body: Buffer | string; readonly contentType: string })

export type Operator =
  | { mode: 'local'; login: 'local' }
  | { mode: 'hosted'; githubId: number; login: string }

export type FleetRequest = IncomingMessage & { user?: Operator }

type RouteAccess =
  | { readonly access: 'repo' | 'repo-query'; readonly grant: Grant }
  | { readonly access?: 'public' | 'runner' | 'session' | 'identity'; readonly grant?: never }

export type Route = RouteAccess & {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  readonly path: RegExp
  readonly handle: (
    request: FleetRequest,
    params: readonly string[],
    stop: AbortSignal,
  ) => Promise<Reply>
}

export function queryOf(request: IncomingMessage): URLSearchParams {
  return new URLSearchParams(request.url?.split('?').slice(1).join('?'))
}

/** An answer that stops the request. Thrown inside a transaction, it also rolls it back. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: { readonly error: string; readonly [detail: string]: unknown },
    readonly headers: OutgoingHttpHeaders = {},
  ) {
    super(body.error)
  }
}

export async function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  // Keep the socket open on refusal, so the client can read the answer.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length
    if (size > maxBytes) {
      request.resume()
      throw new Refusal(400, { error: 'invalid-batch', message: `exceeds ${maxBytes} bytes` })
    }
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}
