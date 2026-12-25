import { describe, expect, it } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { connectionFile, saveConnection } from './connection'

const connection = { hub: 'https://fleet.example.com', runnerId: 'rnr_1', credential: 'secret' }

// #883 AC2: file 0600 in a 0700 directory, or an error. Windows reports 0666 whatever chmod asked.
describe('saveConnection', () => {
  it.each([
    { platform: 'linux', reported: (mode: number) => mode, error: undefined, writes: 1 },
    { platform: 'win32', reported: () => 0o666, error: /permissions/, writes: 0 },
  ])(
    'on $platform the credential is written $writes time(s)',
    async ({ reported, error, writes }) => {
      const fs = new InMemoryFileSystemService({}, '/repo', '/repo')
      const modes = new Map<string, number>()
      let written = 0
      const write = fs.writeFile.bind(fs)
      fs.chmod = async (path, mode) => void modes.set(path, reported(mode))
      fs.stat = async path => ({ mode: modes.get(path) }) as Awaited<ReturnType<typeof fs.stat>>
      fs.writeFile = async (path, content) => {
        written += 1
        await write(path, content)
      }

      const failure = await saveConnection(fs, connection).then(
        () => '',
        (cause: Error) => cause.message,
      )

      expect(failure).toMatch(error ?? /^$/)
      expect(written).toBe(writes)
      expect(fs.existsSync(connectionFile(fs))).toBe(writes === 1)
    },
  )
})
