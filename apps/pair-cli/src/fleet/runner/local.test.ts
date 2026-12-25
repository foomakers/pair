import { describe, expect, it } from 'vitest'
import { InMemoryFileSystemService } from '@pair/content-ops'
import { connectionFile } from '../connection'
import { runningPid } from './local'

// #884 T-1: a stale PID never blocks `fleet start`, a live process always does.
describe('runningPid', () => {
  it.each([
    { platform: 'darwin', command: 'node /opt/homebrew/bin/pair-cli fleet start\n', runs: true },
    { platform: 'linux', command: '/usr/bin/node dist/cli.js fleet start --repo .\n', runs: true },
    { platform: 'linux, PID reused', command: '/usr/sbin/sshd -D\n', runs: false },
    { platform: 'win32, no ps', command: undefined, runs: true },
  ])('on $platform a live PID running `$command` counts: $runs', ({ command, runs }) => {
    const fs = new InMemoryFileSystemService({}, '/repo', '/repo')
    const file = fs.resolve(connectionFile(fs), '../fleet.pid')
    fs.writeFileSync(file, `${process.pid}\n`)
    expect(runningPid(fs, () => command)).toBe(runs ? process.pid : undefined)
  })
})
