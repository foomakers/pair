import { InMemoryFileSystemService } from '@pair/content-ops'
import type { RunStateFile } from '@pair/workflows'
import { afterEach, expect, it, vi } from 'vitest'
import type { FleetOutbox } from '../projection/outbox'
import { createLiveLogs } from './live'

const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }))
vi.mock('@pair/content-ops', async importOriginal => ({
  ...(await importOriginal<typeof import('@pair/content-ops')>()),
  openReadFile: openFile,
}))

afterEach(() => {
  vi.unstubAllEnvs()
  openFile.mockReset()
})

// #886 AC2/AC6: arbitrary project patterns may depend on a later record.
it('defers live chunks with project rules and publishes only the redacted completed transcript', async () => {
  const id = '59722977-8479-4b66-b95f-102851807409'
  const transcript = `/tmp/claude/projects/worktree/${id}.jsonl`
  const record = (content: string) =>
    JSON.stringify({ type: 'assistant', sessionId: id, message: { content } }) + '\n'
  const session = '/repo/.pair/working/runs/run/fleet-session-inspect.json'
  const fs = new InMemoryFileSystemService(
    {
      '/repo/.pair/fleet/settings.json': '{"live":true}',
      [session]: JSON.stringify({ instanceId: 'instance', attempt: 1, sessionId: id }),
      [transcript]: record('sample-123'),
    },
    '/distribution',
    '/',
  )
  vi.stubEnv('CLAUDE_CONFIG_DIR', '/tmp/claude')
  openFile.mockImplementation(async (path: string) => {
    const bytes = await fs.readFileBytes(path)
    return {
      stat: async () => ({ ...(await fs.stat(path)), size: bytes.length, nlink: 1 }),
      read: async (buffer: Buffer, _offset: number, length: number, start: number) => ({
        bytesRead: bytes.copy(buffer, 0, start, start + length),
      }),
      close: async () => undefined,
    }
  })
  const append = vi.fn(async (events: unknown[]) => events)
  const live = createLiveLogs(fs, {
    identity: { runnerId: 'runner', bootId: 'boot' },
    outbox: () => ({ append }) as unknown as FleetOutbox,
    after: 0,
  })
  const repo = { path: '/repo', repo: 'example/repo' }
  const running = {
    instanceId: 'instance',
    steps: { inspect: { state: 'running', executions: 1 } },
  } as unknown as RunStateFile
  const patterns = [{ name: 'project', regex: /sample-123\nassistant: continued/g }]
  live.supported(true)
  await live.observe(repo, [{ runId: 'run', run: { state: running } }], patterns)
  expect(append).not.toHaveBeenCalled()
  await fs.appendFile(transcript, record('continued\nvisible'))
  await live.observe(repo, [{ runId: 'run', run: { state: running } }], patterns)
  expect(append).not.toHaveBeenCalled()
  const finished = {
    instanceId: 'instance',
    steps: { inspect: { state: 'ok', engine: 'claude', sessionId: id, executions: 1 } },
  } as unknown as RunStateFile
  await live.observe(repo, [{ runId: 'run', run: { state: finished } }], patterns)
  expect(append).toHaveBeenCalledOnce()
  const events = append.mock.calls[0]![0] as { data: { text: string } }[]
  expect(events.map(event => event.data.text).join('')).toBe(
    'assistant: [REDACTED:project]\nvisible\n',
  )
})
