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
const line = (content: string) =>
  JSON.stringify({ type: 'user', sessionId, message: { content } }) + '\n'
const record = line('hello')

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

describe('transcript redaction (#886 AC6, 886-01)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    openFile.mockReset()
  })

  const opening = line(`${'x'.repeat(40_000)}\n-----BEGIN ${'PRIVATE' + ' KEY'}-----`)
  const closing = line(`${'y'.repeat(40_000)}\n-----END ${'PRIVATE' + ' KEY'}-----\nvisible again`)

  it('redacts a multiline span before dividing the capture into chunks', async () => {
    const { fs, transcript } = sessionFiles('linux')
    await fs.writeFile(transcript, opening + closing)
    const captured = await readTranscript(fs, sessionId)
    expect(captured?.chunks.join('')).toBe(
      `user: ${'x'.repeat(40_000)}\n[REDACTED:private-key]\nvisible again\n`,
    )
  })

  it('preserves an open multiline span across live reads', async () => {
    const { fs, transcript } = sessionFiles('linux')
    await fs.writeFile(transcript, opening)
    const first = await readTranscript(fs, sessionId)
    expect(first?.chunks.join('')).toBe(`user: ${'x'.repeat(40_000)}\n[REDACTED:private-key]`)

    await fs.appendFile(transcript, closing)
    const next = await readTranscript(fs, sessionId, first?.position)
    expect(next).toMatchObject({ reset: false, chunks: ['\nvisible again\n'] })
  })

  it('redacts across an oversized record and keeps the later tail (#886 T-3, 886-04)', async () => {
    const { fs, transcript } = sessionFiles('linux')
    const boundary = `-----${['BEGIN', 'PRIVATE KEY'].join(' ')}-----`
    const continuation = line('x'.repeat(50_000)).repeat(21)
    await fs.writeFile(transcript, line('x'.repeat(65_536) + boundary) + continuation + closing)

    const captured = await readTranscript(fs, sessionId)
    expect(captured?.chunks.join('')).toBe('[TRUNCATED]\nvisible again\n')
  })

  it('omits the tail when an oversized record cannot be decoded (#886 T-3, 886-04)', async () => {
    const { fs, transcript } = sessionFiles('linux')
    await fs.writeFile(transcript, 'x'.repeat(65_537) + '\n' + line('uncertain tail'))

    const captured = await readTranscript(fs, sessionId)
    expect(captured?.chunks.join('')).toBe('[TRUNCATED]\n')
  })
})
