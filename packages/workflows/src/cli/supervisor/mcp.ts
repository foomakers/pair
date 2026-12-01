import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer, createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { createEventQueue } from '../../engine/watch'

const fields: Record<string, string[]> = {
  retry: ['prompt', 'note'],
  continue: ['note'],
  wait: ['for', 'note'],
  kill: ['note'],
  park: ['note'],
  'ask-human': ['question', 'options', 'recommend', 'note'],
}

type Directive = Record<string, unknown> & { do: string }
type Handler = (name: string, input: unknown) => Promise<string>

function validDuration(duration: string): boolean {
  const multiplier = { s: 1000, m: 60_000, h: 3_600_000 }[duration.slice(-1)]
  return (
    !!multiplier &&
    /^[1-9]\d{0,3}[smh]$/.test(duration) &&
    Number(duration.slice(0, -1)) * multiplier <= 2_147_483_647
  )
}

function validateFields(name: string, data: Record<string, unknown>): string {
  if (typeof data['note'] !== 'string' || !data['note'].trim()) return 'note required'
  if (
    Object.entries(data).some(([key, value]) =>
      key === 'options'
        ? !Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim())
        : typeof value !== 'string' || !value.trim(),
    )
  )
    return 'invalid field value'
  if (name === 'wait' && !data['for']) return 'duration required'
  if (name === 'wait' && !validDuration(String(data['for']))) return 'invalid duration'
  if (name === 'ask-human' && !data['question']) return 'question required'
  return ''
}

function validate(
  name: string,
  input: unknown,
  data: Record<string, unknown>,
  state: { kind: string; budget: number; applied: boolean },
): string {
  const allowed = fields[name]
  if (!allowed) return 'unknown directive'
  if (input !== data || Object.keys(data).some(key => !allowed.includes(key)))
    return 'invalid fields'
  const invalid = validateFields(name, data)
  if (invalid) return invalid
  if (name === 'continue' && ['review', 'gate', 'approval'].includes(state.kind))
    return 'protected step'
  if (state.budget <= 0) return 'budget exhausted'
  if (state.applied) return 'directive already applied'
  return ''
}

type HandlerOptions = {
  stepKind: string
  budget: number
  allowed?: readonly string[]
  isSafePrompt?: (prompt: string) => boolean
  apply: (directive: Directive) => Promise<void>
  append: (entry: { directive: Record<string, unknown>; result: string }) => Promise<void>
}

function unsafePrompt(
  name: string,
  data: Record<string, unknown>,
  check?: (prompt: string) => boolean,
): string {
  return name === 'retry' && typeof data['prompt'] === 'string' && check && !check(data['prompt'])
    ? 'unsafe prompt'
    : ''
}

export function createDirectiveHandler(options: HandlerOptions): Handler {
  let applied = false
  let queue = Promise.resolve()
  return (name, input) => {
    const request = queue.then(async () => {
      const data =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {}
      const reason =
        options.allowed && !options.allowed.includes(name)
          ? 'unsupported directive'
          : validate(name, input, data, {
              kind: options.stepKind,
              budget: options.budget,
              applied,
            }) || unsafePrompt(name, data, options.isSafePrompt)
      const directive = { do: name, ...data }
      if (reason) {
        const result = `refused: ${reason}`
        await options.append({ directive, result })
        return result
      }
      // Reserve before effects: a failed effect must not allow a second application.
      applied = true
      await options.apply(directive)
      await options.append({ directive, result: 'applied' })
      return 'applied'
    })
    queue = request.then(
      () => undefined,
      () => undefined,
    )
    return request
  }
}

/** Watch mode: `next-event` long-polls the queue, `note` goes to `supervisor.md`; the rest are directives. */
export function createWatchHandler(options: {
  queue: ReturnType<typeof createEventQueue>
  note: (text: string) => Promise<void>
  directives: Handler
}): Handler {
  return async (name, input) => {
    if (name === 'next-event') {
      const event = await options.queue.next()
      return event ? JSON.stringify(event) : 'run-ended'
    }
    if (name === 'note') {
      const keys = typeof input === 'object' && input !== null ? Object.keys(input) : []
      const text = (input as { text?: unknown } | null)?.text
      if (keys.length !== 1 || typeof text !== 'string' || !text.trim())
        return 'refused: invalid fields'
      await options.note(text)
      return 'noted'
    }
    return options.directives(name, input)
  }
}

/** Host-owned, per-intervention endpoint. The bridge holds no run state. */
export async function createSupervisorEndpoint(handle: Handler) {
  const dir = await mkdtemp(join(tmpdir(), 'pair-supervisor-'))
  await chmod(dir, 0o700)
  const path = join(dir, 'socket')
  const capability = randomBytes(32).toString('hex')
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    const lines = createInterface({ input: socket })
    lines.on('line', line => {
      void (async () => {
        try {
          const request = JSON.parse(line) as { capability?: unknown; name: string; input: unknown }
          const token =
            typeof request.capability === 'string'
              ? Buffer.from(request.capability)
              : Buffer.alloc(0)
          const expected = Buffer.from(capability)
          if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
            socket.destroy()
            return
          }
          const result = await handle(request.name, request.input)
          socket.write(`${JSON.stringify({ result })}\n`)
        } catch {
          socket.write(`${JSON.stringify({ error: 'request failed' })}\n`)
        }
      })()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  await chmod(path, 0o600)
  return {
    path,
    capability,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      )
      await rm(dir, { recursive: true, force: true })
    },
  }
}

function callEndpoint(
  path: string,
  capability: string,
  name: string,
  input: unknown,
): Promise<string> {
  return new Promise<string>(resolve => {
    const socket = createConnection(path)
    socket.once('error', () => resolve('refused: unavailable'))
    socket.once('connect', () =>
      socket.write(`${JSON.stringify({ capability, name: name, input: input })}\n`),
    )
    const lines = createInterface({ input: socket })
    lines.on('error', () => resolve('refused: unavailable'))
    lines.once('line', line => {
      socket.destroy()
      try {
        const response = JSON.parse(line) as { result?: string; error?: string }
        resolve(
          response.error
            ? `refused: ${response.error}`
            : (response.result ?? 'refused: unavailable'),
        )
      } catch {
        resolve('refused: unavailable')
      }
    })
    socket.once('end', () => resolve('refused: unavailable'))
  })
}

const WATCH_TOOLS = [
  {
    name: 'next-event',
    description: 'Wait for the next run event; costs no tokens while waiting',
    inputSchema: { type: 'object' as const, properties: {}, additionalProperties: false },
  },
  {
    name: 'note',
    description: 'Append a note to supervisor.md in the run directory',
    inputSchema: {
      type: 'object' as const,
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
]

export function listTools(watch: boolean) {
  return [
    ...(watch ? WATCH_TOOLS : []),
    ...Object.entries(fields)
      .filter(([name]) => !(watch && name === 'ask-human'))
      .map(([name, keys]) => ({
        name,
        description: `Request ${name}`,
        inputSchema: {
          type: 'object' as const,
          properties: Object.fromEntries(
            keys.map(key => [
              key,
              key === 'options' ? { type: 'array', items: { type: 'string' } } : { type: 'string' },
            ]),
          ),
          required: [
            'note',
            ...(name === 'wait' ? ['for'] : name === 'ask-human' ? ['question'] : []),
          ],
          additionalProperties: false,
        },
      })),
  ]
}

/** Run in the agent-launched process; stdout is reserved for MCP. */
export async function runSupervisorBridge(path: string, capability: string, watch = false) {
  const server = new Server(
    { name: 'pair-supervisor', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(watch) }))
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const result = await callEndpoint(
      path,
      capability,
      request.params.name,
      request.params.arguments,
    )
    return { content: [{ type: 'text', text: result }] }
  })
  await server.connect(new StdioServerTransport())
}
