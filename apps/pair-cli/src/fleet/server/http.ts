import type { IncomingMessage } from 'http'

export type Reply =
  | { readonly status: number; readonly body: object }
  | { readonly status: 200; readonly body: Buffer; readonly contentType: string }

/** An answer that stops the request. Thrown inside a transaction, it also rolls it back. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: { readonly error: string; readonly [detail: string]: unknown },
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
