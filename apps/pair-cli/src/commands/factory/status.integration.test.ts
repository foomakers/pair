import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileSystemService as disk } from '@pair/content-ops'
import { factoryLineKey } from '@pair/workflows'
import { LOCK_DIRECTORY } from '@pair/workflows/cli'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'

const factory = '.pair/adoption/tech/factories/demo.yaml'
const started = (day: string) => ({
  startedAt: `2026-12-${day}T08:00:00.000Z`,
  trigger: 'manual',
  cardIds: [],
})
let project: string

function write(path: string, content: string) {
  const file = join(project, path)
  disk.mkdirSync(dirname(file), { recursive: true })
  disk.writeFileSync(file, content)
}

function lineKey(line: string) {
  return factoryLineKey({ file: join(project, factory), line })
}

function record(line: string) {
  return join('scratch/automation/factory', `${lineKey(line)}.json`)
}

function holder(line: string, pid: number) {
  const path = join('scratch', LOCK_DIRECTORY, lineKey(line), 'holder.json')
  write(path, JSON.stringify({ pid, acquiredAt: started('29').startedAt }))
}

function status(...options: string[]) {
  const result = spawnSync(process.execPath, [...CLI_ENTRY, 'factory', 'status', ...options], {
    cwd: project,
    env: { ...process.env, INIT_CWD: project, PATH: project },
    encoding: 'utf8',
    timeout: 8_000,
  })
  if (result.error !== undefined) throw result.error
  return result
}

type FileSnapshot = readonly [string, number, string | null]

function files(directory = project): FileSnapshot[] {
  return disk
    .readdirSync(directory)
    .flatMap(entry => {
      const path = join(directory, entry.name)
      const snapshot: FileSnapshot = [
        relative(project, path),
        disk.statSync(path).mtimeMs,
        entry.isFile() ? disk.readFileSync(path) : null,
      ]
      return entry.isDirectory() ? [snapshot, ...files(path)] : [snapshot]
    })
    .sort(([a], [b]) => a.localeCompare(b))
}

beforeEach(() => {
  project = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-factory-status-')))
  write('pair.config.json', '{"working_path":"scratch"}')
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    'version: 1\nname: quick\nsteps:\n  build: { kind: gate, with: { checks: [ci-green] } }\n',
  )
  write(factory, 'lines:\n  healthy: { workflow: quick, on: manual }\n')
})

afterEach(() => disk.rmSync(project, { recursive: true, force: true }))

describe('factory status (#930 AC1, AC5, AC6)', () => {
  it('reports live and interrupted starts in both formats without changing the working area', () => {
    write(
      factory,
      `lines:
  dispatch: { workflow: quick, on: schedule, cron: '15 6 1 * *', timezone: UTC }
  stopped: { workflow: quick, on: manual }
  untouched: { workflow: quick, on: manual }
`,
    )
    const lastSkip = { at: '2026-12-29T08:01:00.000Z', reason: 'already running' }
    write(record('dispatch'), JSON.stringify({ starts: [started('27'), started('29')], lastSkip }))
    write(record('stopped'), JSON.stringify({ starts: [started('28')] }))
    holder('dispatch', process.pid)
    holder('stopped', 2_147_483_647)
    const before = files()

    const machine = status('--factory', factory, '--starts', '3', '--json')
    const table = status('--starts', '3')

    expect(machine.status, machine.stderr).toBe(0)
    expect(table.status, table.stderr).toBe(0)
    const { lines } = JSON.parse(machine.stdout)
    expect(lines).toHaveLength(3)
    const active = lines.find((line: { name: string }) => line.name === 'dispatch')
    expect(active).toMatchObject({
      startRule: 'schedule',
      cron: '15 6 1 * *',
      timezone: 'UTC',
      activeRun: { pid: process.pid },
      lastSkip,
      starts: [
        { startedAt: started('29').startedAt, result: 'running' },
        { startedAt: started('27').startedAt, result: 'interrupted' },
      ],
    })
    expect(lines).toContainEqual(
      expect.objectContaining({
        name: 'stopped',
        startRule: 'manual',
        nextDue: 'manual',
        activeRun: null,
        starts: [
          expect.objectContaining({ startedAt: started('28').startedAt, result: 'interrupted' }),
        ],
      }),
    )
    expect(lines).toContainEqual(expect.objectContaining({ name: 'untouched', starts: [] }))
    expect(table.stdout).toMatch(/dispatch[^\n]*schedule[^\n]*15 6 1 \* \*[^\n]*UTC/i)
    expect(table.stdout).toContain(active.nextDue)
    expect(table.stdout).toContain(String(process.pid))
    expect(table.stdout).toContain(lastSkip.reason)
    expect(table.stdout).toContain(lastSkip.at)
    expect(table.stdout).toMatch(/stopped[^\n]*manual[^\n]*interrupted/i)
    expect(table.stdout).toMatch(/untouched[^\n]*never/i)
    for (const start of [started('29'), started('28'), started('27')]) {
      expect(table.stdout).toContain(start.startedAt)
    }
    expect(table.stdout.indexOf(started('29').startedAt)).toBeLessThan(
      table.stdout.indexOf(started('27').startedAt),
    )
    expect(files()).toEqual(before)
  })

  it('shows an unreadable record alongside healthy lines in both formats', () => {
    write(
      factory,
      'lines:\n  damaged: { workflow: quick, on: manual }\n  healthy: { workflow: quick, on: manual }\n',
    )
    write(record('damaged'), '{ incomplete')

    const machine = status('--json')
    const table = status()

    expect(machine.stdout, machine.stderr).not.toBe('')
    expect(JSON.parse(machine.stdout).lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'damaged',
          error: expect.stringMatching(/unreadable.*record/i),
        }),
        expect.objectContaining({ name: 'healthy', starts: [] }),
      ]),
    )
    expect(table.stdout).toMatch(/damaged[^\n]*unreadable[^\n]*record/i)
    expect(table.stdout).toMatch(/healthy[^\n]*never/i)
    expect(disk.readFileSync(join(project, record('damaged')))).toBe('{ incomplete')
  })

  it('exits with a validation error for an invalid factory', () => {
    write(factory, 'lines:\n  healthy: { workflow: quick, on: wrong }\n')

    const result = status('--json')

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/demo\.yaml:2[^\n]*manual[^\n]*schedule/i)
    expect(result.stdout).toBe('')
  })

  it.each(['0', '-1', '1.5', 'many'])('rejects %s as a start count (AC6)', value => {
    const result = status('--starts', value)

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/--starts[^\n]*positive (?:integer|whole number)/i)
  })
})

it('shows spend and limits in JSON and the table (#930 AC2, AC3, AC5)', () => {
  write(
    factory,
    `lines:
  healthy:
    workflow: quick
    on: manual
    limits: { duration-minutes: 30, token-budget: 4000 }
`,
  )
  const start = started('29')
  write(
    record('healthy'),
    JSON.stringify({
      starts: [
        {
          ...start,
          endedAt: '2026-12-29T08:01:00.000Z',
          cardIds: ['42'],
          result: 'ok',
          stepRanges: [{ card: '42', ledger: 'quick-42--instance.jsonl', from: 0, to: 1 }],
        },
      ],
    }),
  )
  write(
    'scratch/telemetry/quick-42--instance.jsonl',
    JSON.stringify({
      schema: 2,
      type: 'step',
      run: 'quick-42',
      workflow: 'quick',
      card: '42',
      step: 'build',
      kind: 'gate',
      uses: '',
      host: 'pair-run',
      engine: 'pair',
      startedAt: start.startedAt,
      durationMs: 12_000,
      tokens: {
        read: { source: 'measured', value: 60 },
        cached: { source: 'unknown', value: null },
        written: { source: 'measured', value: 15 },
      },
      status: 'ok',
      attempt: 1,
    }) + '\n',
  )

  const machine = status('--json')
  const table = status()

  expect(machine.status, machine.stderr).toBe(0)
  expect(table.status, table.stderr).toBe(0)
  expect(JSON.parse(machine.stdout).lines[0]).toMatchObject({
    limits: { 'duration-minutes': 30, 'token-budget': 4000 },
    starts: [{ spend: { durationMs: 12_000, tokens: { value: 75, incomplete: true } } }],
  })
  const row = table.stdout.split('\n').find(line => line.includes(start.startedAt))
  expect(row, table.stdout).toMatch(/\b(?:12[,.]?000\s*ms|12(?:\.0+)?\s*s)\b/i)
  expect(row, table.stdout).toMatch(/\b30\s*m(?:in(?:utes)?)?\b/i)
  expect(row, table.stdout).toMatch(/\b75\b[^\n]*\bincomplete\b/i)
  expect(row, table.stdout).toMatch(/\b4[,.]?000\b/)
})
