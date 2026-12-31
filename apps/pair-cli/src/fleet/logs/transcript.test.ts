import { InMemoryFileSystemService } from '@pair/content-ops'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readTranscript } from './transcript'

const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }))
vi.mock('@pair/content-ops', async importOriginal => ({
  ...(await importOriginal<typeof import('@pair/content-ops')>()),
  openReadFile: openFile,
}))

const config = '/tmp/Claude Code'
const sessionId = '59722977-8479-4b66-b95f-102851807409'
const record = JSON.stringify({ type: 'user', sessionId, message: { content: 'hello' } }) + '\n'

function sessionFiles(platform: 'darwin' | 'linux') {
  const root = platform === 'darwin' ? `/private${config}` : config
  const transcript = `${root}/projects/worktree/${sessionId}.jsonl`
  const outside = `${root}/foreign.jsonl`
  const fs = new InMemoryFileSystemService(
    { [transcript]: record, [outside]: record },
    '/distribution',
    '/',
  )
  if (platform === 'darwin') fs.symlinkSync('/private/tmp', '/tmp')
  vi.stubEnv('CLAUDE_CONFIG_DIR', config)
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
  return { fs, transcript, outside }
}

// #886 T-3: a runner may resolve /tmp to its physical directory before opening the transcript.
describe.each(['linux', 'darwin'] as const)('Claude project paths on %s', platform => {
  afterEach(() => {
    vi.unstubAllEnvs()
    openFile.mockReset()
  })

  it('reads from the physical project directory of the configured Claude home', async () => {
    const { fs, transcript } = sessionFiles(platform)
    expect(await readTranscript(fs, sessionId)).toMatchObject({ chunks: ['user: hello\n'] })
    expect(openFile).toHaveBeenCalledExactlyOnceWith(transcript, { noFollow: true })
  })

  it('rejects a session file that points outside the project directory', async () => {
    const { fs, transcript, outside } = sessionFiles(platform)
    await fs.unlink(transcript)
    fs.symlinkSync(outside, transcript)
    expect(await readTranscript(fs, sessionId)).toBeUndefined()
    expect(openFile).not.toHaveBeenCalled()
  })
})
