import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileSystemService as disk } from '@pair/content-ops'
import { LOCK_DIRECTORY } from '@pair/workflows/cli'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import * as hostProcess from '../run/host-process'
import { handleFactoryCommand, parseFactoryCommand } from './index'

const facts = '.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs'
const noCards = { status: 0, stdout: '{"cards":[]}', stderr: '' }
let project: string

function write(path: string, content: string) {
  const target = join(project, path)
  disk.mkdirSync(dirname(target), { recursive: true })
  disk.writeFileSync(target, content)
}

function lockPaths() {
  const directory = join(project, 'scratch', LOCK_DIRECTORY)
  return disk.existsSync(directory)
    ? disk.readdirSync(directory).map(entry => join(directory, entry.name))
    : []
}

function run(line = 'shipping') {
  return handleFactoryCommand(parseFactoryCommand({}, ['run', line]), {
    ...disk,
    currentWorkingDirectory: () => project,
  })
}

function runProcess(signal?: 'SIGKILL' | 'SIGINT') {
  write(
    facts,
    `${signal === undefined ? '' : `process.kill(process.ppid, '${signal}')\n`}` +
      `console.log(${JSON.stringify(noCards.stdout)})\n`,
  )
  const result = spawnSync(process.execPath, [...CLI_ENTRY, 'factory', 'run', 'shipping'], {
    cwd: project,
    env: { ...process.env, INIT_CWD: project },
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (result.error !== undefined) throw result.error
  return result
}

beforeEach(() => {
  project = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-factory-lock-')))
  write('pair.config.json', JSON.stringify({ working_path: 'scratch' }))
  write(
    '.pair/adoption/tech/factories/demo.yaml',
    `lines:
  shipping: { workflow: delivery, on: schedule }
  triage: { workflow: delivery, on: manual }
`,
  )
  write(
    '.pair/adoption/tech/workflows/delivery.yaml',
    `version: 1
name: delivery
steps:
  build: { kind: gate, with: { checks: [ci-green] } }
`,
  )
  write(facts, '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  disk.rmSync(project, { recursive: true, force: true })
})

describe('factory line locks (#927 AC4)', () => {
  it('refuses a live line before tracker planning and allows a different line', async () => {
    let startPlanning!: () => void
    const planning = new Promise<void>(resolve => (startPlanning = resolve))
    let finishPlanning!: () => void
    const held = new Promise<void>(resolve => (finishPlanning = resolve))
    const tracker = vi
      .spyOn(hostProcess, 'runHostProcess')
      .mockImplementationOnce(async () => {
        startPlanning()
        await held
        return noCards
      })
      .mockResolvedValue(noCards)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = run()

    try {
      await Promise.race([
        planning,
        first.then(code => {
          throw new Error(`Shipping returned ${code} before reaching tracker planning`)
        }),
      ])
      expect(await run('triage')).toBe(0)
      expect(tracker).toHaveBeenCalledTimes(2)
      expect(await run()).toBe(1)
      expect(tracker).toHaveBeenCalledTimes(2)
      const [path] = lockPaths()
      expect(path).toBeDefined()
      const { acquiredAt, pid } = JSON.parse(disk.readFileSync(join(path!, 'holder.json')))
      expect(pid).toBe(process.pid)
      expect(acquiredAt).toEqual(expect.any(String))
      const message = error.mock.calls.flat().join('\n')
      expect(message).toContain(String(pid))
      expect(message).toContain(acquiredAt)
      expect(message).toContain(path!)
    } finally {
      finishPlanning()
      expect(await first).toBe(0)
    }
    expect(lockPaths()).toEqual([])
    expect(await run()).toBe(0)
  })

  it('allows a new start after tracker planning fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(hostProcess, 'runHostProcess')
      .mockResolvedValueOnce({ status: 1, stdout: '', stderr: 'tracker unavailable' })
      .mockResolvedValue(noCards)

    expect(await run()).toBe(1)
    expect(error.mock.calls.flat().join('\n')).toContain('tracker unavailable')
    expect(lockPaths()).toEqual([])
    expect(await run()).toBe(0)
  })

  it('reclaims the lock after a launcher dies during planning', () => {
    const crashed = runProcess('SIGKILL')
    expect(crashed.signal, crashed.stderr).toBe('SIGKILL')
    expect(lockPaths()).toHaveLength(1)

    const restarted = runProcess()
    expect(restarted.status, restarted.stderr).toBe(0)
    expect(restarted.stdout).toContain('none selected')
    expect(lockPaths()).toEqual([])
  })

  it('releases the lock on SIGINT during planning', () => {
    const interrupted = runProcess('SIGINT')
    expect(interrupted.status, interrupted.stderr).toBe(130)
    expect(lockPaths()).toEqual([])

    const restarted = runProcess()
    expect(restarted.status, restarted.stderr).toBe(0)
    expect(restarted.stdout).toContain('none selected')
  })
})
