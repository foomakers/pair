import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileSystemService as fs } from '@pair/content-ops'
import { execFileSync } from 'child_process'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { ghBoard } from './card-board'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import { runHostProcess } from './host-process'

vi.mock('./host-process', () => ({ runHostProcess: vi.fn() }))

// AC-13: the board state set on the card's project item, membership first. Fake `gh`, real adapter.
const SCRIPTS = resolve(__dirname, '../../../../../.claude/skills/pair-capability-workflow/scripts')
const WOW = '# way\n\n- `pm-project`: `B`\n- GitHub Projects\n'

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const setup = (member: boolean, failWrites = false) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'pair-board-'))
  scratch.push(dir)
  const log = join(dir, 'log.json')
  fs.writeFileSync(log, JSON.stringify({ member }))
  fs.mkdirSync(join(dir, '.pair/adoption/tech'), { recursive: true })
  fs.writeFileSync(join(dir, '.pair/adoption/tech/way-of-working.md'), WOW)
  const bin = join(dir, 'gh')
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); const s = JSON.parse(fs.readFileSync(${JSON.stringify(log)}, 'utf8'))
s.limit = process.env.PAIR_HOST_COMMAND_TIMEOUT_MS
const out = x => process.stdout.write(JSON.stringify(x))
const path = a.find(x => x.startsWith('repos/') || x.startsWith('orgs/')); const verb = a[a.indexOf('-X') + 1]
const write = a.includes('-X') ? JSON.parse(fs.readFileSync(0, 'utf8')) : undefined
const item = () => ({ id: 9, content_type: 'Issue', content: { number: 627, repository_url: 'https://api.github.com/repos/o/r' }, fields: [{ id: 5, value: s.set ? { id: s.set, name: { raw: s.set === 'o2' ? 'Review' : 'Todo' } } : null }] })
const save = () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(s))
if (path === 'repos/{owner}/{repo}') process.stdout.write('o/r\\n')
else if (path.startsWith('orgs/o/projectsV2?')) out([{ node_id: 'P1', title: 'B', number: 1 }])
else if (path.includes('/fields?')) out([{ id: 5, name: 'Status', data_type: 'single_select', options: [{ id: 'o1', name: { raw: 'Todo' } }, { id: 'o2', name: { raw: 'Review' } }] }])
else if (path.includes('/items?')) out(s.member ? [item()] : [])
else if (verb === 'POST') { ${failWrites ? 'process.exit(1)' : 's.member = true'} ; out({ id: 9 }) }
else { if (verb === 'PATCH') s.set = write.fields[0].value; out(item()) }
save()
`,
  )
  fs.chmodSync(bin, 0o755)
  return { dir, bin, read: () => JSON.parse(fs.readFileSync(log)) }
}

/** As released: tsc output bundled by ncc (package-manual.sh). */
const bundled = (dir: string): typeof ghBoard => {
  const entry = join(dir, 'card-board.js')
  const { outputText } = ts.transpileModule(fs.readFileSync(join(__dirname, 'card-board.ts')), {
    compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 },
  })
  fs.writeFileSync(entry, outputText)
  const out = join(dir, 'bundle')
  const ncc = require.resolve('@vercel/ncc/dist/ncc/cli.js')
  const args = [ncc, 'build', entry, '--minify', '-o', out]
  execFileSync(process.execPath, args, { stdio: 'pipe' })
  return createRequire(__filename)(join(out, 'index.js')).ghBoard
}

describe('ghBoard.setState', () => {
  it('sets the Status option id of the literal on the card item', async () => {
    const t = setup(true)
    await ghBoard(fs, SCRIPTS, t.dir, { ghBin: t.bin }).setState('627', 'Review')
    expect(t.read().set).toBe('o2')
  })

  it('loads the adapter from the bundled CLI (#871; platform: darwin, linux)', async () => {
    const t = setup(true)
    const scripts = join(t.dir, 'sp #ace')
    execFileSync('cp', ['-R', SCRIPTS, scripts])
    await bundled(t.dir)(fs, scripts, t.dir, { ghBin: t.bin }).setState('627', 'Review')
    expect(t.read().set).toBe('o2')
  }, 60_000)

  it('adds the item when it is not on the board, then sets the state', async () => {
    const t = setup(false)
    await ghBoard(fs, SCRIPTS, t.dir, { ghBin: t.bin }).setState('627', 'Review')
    expect(t.read().member).toBe(true)
    expect(t.read().set).toBe('o2')
  })

  it('throws what the read observed when membership stays unconfirmed; no state written', async () => {
    const t = setup(false, true)
    await expect(
      ghBoard(fs, SCRIPTS, t.dir, { ghBin: t.bin }).setState('627', 'Review'),
    ).rejects.toThrow(/membership unconfirmed/)
    expect(t.read().set).toBeUndefined()
  })
})

describe('host command timeout of the CLI board calls (#923 AC2, AC3, AC6, F5)', () => {
  afterEach(() => vi.unstubAllEnvs())

  /** `pair run` on a real project directory; only the board reaches `gh` in this process. */
  const runImplement = async (t: ReturnType<typeof setup>, setting: string) => {
    const write = (path: string, content: string) => {
      fs.mkdirSync(join(t.dir, path, '..'), { recursive: true })
      fs.writeFileSync(join(t.dir, path), content)
    }
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${WOW}\n## State Mapping\n\n| Board state | Macrostate |\n| --- | --- |\n| Todo | Draft |\n| Review | In Progress |\n`,
    )
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  implement: { kind: implement }\n',
    )
    write(
      '.pair/adoption/tech/configurations/mine.yaml',
      `version: 1\nname: mine\ndefaults: { engine: claude }\n${setting}`,
    )
    write(
      '.claude/skills/pair-process-implement/SKILL.md',
      '---\nname: pair-process-implement\n---\n',
    )
    execFileSync('cp', ['-R', resolve(SCRIPTS, '..'), join(t.dir, '.claude/skills')])
    vi.stubEnv('PAIR_GH_BIN', t.bin)
    vi.mocked(runHostProcess).mockResolvedValue({ status: 0, stdout: '{}', stderr: '' })
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')))
    vi.spyOn(console, 'error').mockImplementation((...args) => void lines.push(args.join(' ')))
    await handleRunCommand(
      parseRunCommand({ card: '627', cwd: t.dir, config: 'mine' }, ['quick']),
      fs,
      {
        workflow: {
          runIteration: async () => ({ outcome: 'failed', detail: 'stop here' }),
          readCard: async () => ({ title: 'A card' }),
          prepareWorktree: async () => t.dir,
          engineAvailable: () => true,
        },
        acquireLock: () => ({
          kind: 'acquired',
          lock: { path: join(t.dir, 'lock'), release: () => undefined },
        }),
      },
    )
    vi.restoreAllMocks()
    return lines.join('\n')
  }

  it.each([
    ['host-command-timeout-seconds: 90\n', '90000'],
    ['host-command-timeout-seconds: 5\n', '5000'],
    ['', '30000'],
  ])('passes the limit of configuration %j to the adapter', async (setting, limit) => {
    const t = setup(true)
    const output = await runImplement(t, setting)
    expect(t.read().set, output).toBe('o2')
    expect(t.read().limit).toBe(limit)
    expect(process.env['PAIR_HOST_COMMAND_TIMEOUT_MS']).toBeUndefined()
  })

  it('stops a slow board call at the limit and names the setting', async () => {
    const t = setup(true)
    fs.writeFileSync(t.bin, '#!/usr/bin/env node\nsetTimeout(() => {}, 20_000)\n')
    const output = await runImplement(t, 'host-command-timeout-seconds: 1\n')
    expect(output).toMatch(/card state Review not set: .*1000 ms.*host-command-timeout-seconds/)
  })
})
