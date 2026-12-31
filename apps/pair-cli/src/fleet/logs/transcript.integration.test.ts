import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileSystemService as fs } from '@pair/content-ops'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readTranscript } from './transcript'

const sessionId = '59722977-8479-4b66-b95f-102851807409'
const record = (content: string) =>
  JSON.stringify({ type: 'user', sessionId, message: { content } }) + '\n'

// #886 T-3, AC6 (886-04): each extracted record includes "user: " and a newline.
it.each([50_000_000, 50_000_001])(
  'keeps the redacted tail with project rules at %i extracted bytes',
  async bytes => {
    const home = fs.mkdtempSync(join(tmpdir(), 'pair-transcript-'))
    onTestFinished(() => {
      vi.unstubAllEnvs()
      fs.rmSync(home, { recursive: true, force: true })
    })
    vi.stubEnv('CLAUDE_CONFIG_DIR', home)
    const project = join(home, 'projects', 'worktree')
    fs.mkdirSync(project, { recursive: true })
    const filler = record('x'.repeat(49_993))
    // The match starts outside the last 5 MB and closes in the final record.
    const opening = record('OPEN'.padEnd(49_993, 'x'))
    const closing = record('CLOSE\nEND OF SESSION'.padStart(bytes - 999 * 50_000 - 7, 'x'))
    fs.writeFileSync(
      join(project, `${sessionId}.jsonl`),
      filler.repeat(898) + opening + filler.repeat(100) + closing,
    )

    const capture = await readTranscript(fs, sessionId, undefined, [
      { name: 'project', regex: /OPEN[\s\S]*?CLOSE/g },
    ])
    const text = capture?.chunks.join('') ?? ''
    expect(Buffer.byteLength(text)).toBe(5_000_000)
    expect(text.startsWith('[TRUNCATED]\n')).toBe(true)
    expect(text.endsWith('user: [REDACTED:project]\nEND OF SESSION\n')).toBe(true)
  },
)
