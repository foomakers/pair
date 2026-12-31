import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileSystemService as disk } from '@pair/content-ops'
import { factoryLineKey } from '@pair/workflows'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLI_ENTRY } from '../../test-utils/cli-entry'

const exec = promisify(execFile)
const FOREIGN = '# mine\nMAILTO=me\n0 1 * * * /usr/bin/backup --all # pair-factory-tick:other\n'
const FACTS = '.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs'
const FACTORY = '.pair/adoption/tech/factories/demo.yaml'
const SHIPPED_SCRIPTS = resolve(
  __dirname,
  '../../../../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts',
)

let root: string
let bin: string
let store: string
let project: string

function write(path: string, content: string) {
  disk.mkdirSync(dirname(path), { recursive: true })
  disk.writeFileSync(path, content)
}

/** The only PATH directory of a test: the machine's own crontab is unreachable. */
function script(name: string, body: string) {
  write(join(bin, name), `#!/bin/sh\n${body}\n`)
  execFileSync('/bin/chmod', ['+x', join(bin, name)])
}

function link(target: string, path: string) {
  disk.mkdirSync(dirname(path), { recursive: true })
  execFileSync('/bin/ln', ['-s', target, path])
}

function createProject(name: string) {
  const path = join(root, name)
  write(join(path, 'pair.config.json'), JSON.stringify({ working_path: 'scratch' }))
  write(
    join(path, '.pair/adoption/tech/workflows/quick.yaml'),
    'version: 1\nname: quick\nsteps:\n  build: { kind: implement, skill: build }\n',
  )
  write(join(path, '.claude/skills/build/SKILL.md'), '---\nname: build\n---\n')
  write(
    join(path, FACTORY),
    "lines:\n  nightly: { workflow: quick, on: schedule, timezone: UTC, cron: '* * * * *' }\n",
  )
  write(
    join(path, FACTS),
    "console.log(JSON.stringify(process.argv[2] === 'whoami' ? { login: 'me' } : { cards: [] }))\n",
  )
  link(join(SHIPPED_SCRIPTS, 'host'), join(path, dirname(FACTS), 'host'))
  git(path, 'init', '-q')
  git(path, 'commit', '-q', '--allow-empty', '-m', 'Initial')
  return path
}

function git(cwd: string, ...args: string[]) {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  execFileSync('git', [...identity, ...args], { cwd })
}

function factory(
  args: readonly string[],
  { cwd = project, entry = CLI_ENTRY, env = {} as NodeJS.ProcessEnv } = {},
) {
  return exec(process.execPath, [...entry, 'factory', ...args], {
    cwd,
    env: { HOME: root, PATH: bin, ...env },
    timeout: 20_000,
  }).then(
    ({ stdout, stderr }) => ({ status: 0, stdout, stderr }),
    error => {
      if (typeof error.code !== 'number') throw error
      return { status: error.code, stdout: error.stdout as string, stderr: error.stderr as string }
    },
  )
}

const crontab = () => (disk.existsSync(store) ? disk.readFileSync(store) : undefined)
const entries = () => (crontab() ?? '').split('\n').filter(line => line.includes('factory tick'))

async function duringInstallPreflight(changeCrontab: () => Promise<void>) {
  const ready = join(root, 'preflight-ready')
  const release = join(root, 'preflight-release')
  write(
    join(project, FACTS),
    `import { existsSync, watch, writeFileSync } from 'node:fs'
const watcher = watch(${JSON.stringify(root)}, () => {
  if (!existsSync(${JSON.stringify(release)})) return
  watcher.close()
  console.log('{"login":"me"}')
})
writeFileSync(${JSON.stringify(ready)}, '')
`,
  )
  const install = factory(['install', '--interval', '10'])
  try {
    await expect.poll(() => disk.existsSync(ready), { timeout: 5_000 }).toBe(true)
    await changeCrontab()
  } finally {
    write(release, '')
    await install
  }
  return install
}

function stubCrontab(writer = `/bin/cat > '${store}'`) {
  script(
    'crontab',
    `if [ "$1" = -l ]; then
  [ -f '${store}' ] || { echo 'crontab: no crontab for tester' >&2; exit 1; }
  /bin/cat '${store}'
else ${writer}; fi`,
  )
}

beforeEach(() => {
  root = disk.realpathSync(disk.mkdtempSync(join(tmpdir(), 'pair-factory-timer-')))
  bin = join(root, 'bin')
  store = join(root, 'crontab')
  stubCrontab()
  script('claude', '[ "$1 $2" = "auth status" ]')
  script('gh', 'echo me')
  link(process.execPath, join(bin, 'node'))
  const gitPath = process.env['PATH']!.split(delimiter).find(dir =>
    disk.existsSync(join(dir, 'git')),
  )
  script('git', `exec '${join(gitPath!, 'git')}' "$@"`)
  project = createProject('one')
})

afterEach(() => disk.rmSync(root, { recursive: true, force: true }))

describe('factory status (#930 AC4, AC5)', () => {
  it.each([
    { installed: true, interval: 10, expected: /\btimer\b[:\s|]*installed\b[^\n]*\b10\s*min/i },
    { installed: false, interval: null, expected: /\btimer\b[^\n]*\bnot installed\b/i },
  ])(
    'reports installed=$installed in the table and JSON without writing cron',
    async ({ installed, interval, expected }) => {
      expect(await factory(['install', '--interval', '10'])).toMatchObject({ status: 0 })
      const cwd = installed ? project : createProject('two')
      const before = crontab()
      const writeAttempt = join(root, 'unexpected-crontab-write')
      stubCrontab(`echo unexpected > '${writeAttempt}'; exit 1`)

      const [table, machine] = await Promise.all([
        factory(['status'], { cwd }),
        factory(['status', '--json'], { cwd }),
      ])

      expect(disk.existsSync(writeAttempt)).toBe(false)
      expect(crontab()).toBe(before)
      expect(table.status, table.stderr).toBe(0)
      expect(machine.status, machine.stderr).toBe(0)
      expect.soft(table.stdout).toMatch(expected)
      expect(JSON.parse(machine.stdout).timer).toEqual({ installed, interval })
    },
  )
})

describe('factory install (#929)', () => {
  it('creates one entry in an empty crontab and prints it with its interval and log (AC1)', async () => {
    const result = await factory(['install'])
    expect(result).toMatchObject({ status: 0, stderr: '' })
    const [entry, ...others] = entries()
    expect(others).toEqual([])
    expect(crontab()).toBe(`${entry}\n`)
    expect(entry).toMatch(/^\*\/5 \* \* \* \* /)
    expect(result.stdout).toContain(entry)
    expect(result.stdout).toContain('every 5 minutes')
    expect(result.stdout).toContain(join(project, 'scratch/automation/factory/timer.log'))
  })

  it('repeats without changes, updates the interval in place and keeps foreign entries (AC2)', async () => {
    write(store, FOREIGN)
    await factory(['install', '--interval', '10'])
    const installed = crontab()
    expect(installed).toBe(`${FOREIGN}${entries()[0]}\n`)

    const repeated = await factory(['install'])
    expect(repeated.stdout).toContain('No change')
    expect(crontab()).toBe(installed)

    const updated = await factory(['install', '--interval', '1'])
    expect(updated.stdout).toContain('Updated')
    expect(crontab()).toBe(installed!.replace('*/10 ', '*/1 '))
  })

  it('keeps the selected factory across bare and interval-only reinstalls (AC2, PR984-03)', async () => {
    const custom = "ops/team's 100%.yaml"
    write(join(project, custom), disk.readFileSync(join(project, FACTORY)))
    expect(await factory(['install', '--factory', custom])).toMatchObject({ status: 0 })
    const installed = crontab()!
    expect(installed).toContain('--factory')

    const repeated = await factory(['install'])
    expect(repeated.stdout).toContain('No change')
    expect(crontab()).toBe(installed)

    expect(await factory(['install', '--interval', '10'])).toMatchObject({ status: 0 })
    expect(crontab()).toBe(installed.replace('*/5 ', '*/10 '))

    expect(await factory(['install', '--factory', 'demo'])).toMatchObject({ status: 0 })
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toMatch(/^\*\/10 /)
    expect(entries()[0]).toContain(`--factory '${join(project, FACTORY)}'`)
  })

  it('keeps both entries when repositories install concurrently (AC1, PR984-04)', async () => {
    const second = createProject('two')
    write(store, FOREIGN)
    const first = await duringInstallPreflight(async () => {
      expect(await factory(['install'], { cwd: second })).toMatchObject({ status: 0 })
    })

    expect(first).toMatchObject({ status: 0 })
    expect(entries()).toHaveLength(2)
    expect(entries().some(entry => entry.includes(`cd '${project}' `))).toBe(true)
    expect(entries().some(entry => entry.includes(`cd '${second}' `))).toBe(true)
    expect(crontab()).toContain(FOREIGN)
  })

  it.each(['installer', 'writer parent'] as const)(
    'keeps the crontab locked after killing the %s during a write (AC1, PR984-04)',
    async interrupted => {
      const second = createProject('two')
      const ready = join(root, 'writer-ready')
      const release = join(root, 'writer-release')
      const done = join(root, 'writer-done')
      const account = join(root, 'account.cjs')
      write(account, 'require("node:os").userInfo = () => ({ homedir: process.env.HOME })\n')
      const env = { HOME: root, PATH: bin, NODE_OPTIONS: `--require=${account}` }
      const writer = join(root, 'writer.cjs')
      write(
        writer,
        `const fs = require('node:fs')
const content = fs.readFileSync(0)
const watcher = fs.watch(${JSON.stringify(root)}, finish)
fs.writeFileSync(${JSON.stringify(`${ready}.tmp`)}, String(process.ppid))
fs.renameSync(${JSON.stringify(`${ready}.tmp`)}, ${JSON.stringify(ready)})
finish()
function finish() {
  if (!fs.existsSync(${JSON.stringify(release)})) return
  watcher.close()
  fs.writeFileSync(${JSON.stringify(store)}, content)
  fs.writeFileSync(${JSON.stringify(done)}, '')
}
`,
      )
      stubCrontab(`
  if [ "$PWD" = '${project}' ]; then exec node '${writer}'; fi
  /bin/cat > '${store}'`)
      write(store, FOREIGN)
      const installer = spawn(process.execPath, [...CLI_ENTRY, 'factory', 'install'], {
        cwd: project,
        env,
        stdio: 'ignore',
      })
      const exited = once(installer, 'exit')

      try {
        await expect.poll(() => disk.existsSync(ready), { timeout: 5_000 }).toBe(true)
        const pid = interrupted === 'installer' ? installer.pid! : Number(disk.readFileSync(ready))
        process.kill(pid, 'SIGKILL')
        expect(await exited).toEqual(pid === installer.pid ? [null, 'SIGKILL'] : [1, null])

        const competing = await factory(['install'], { cwd: second, env })
        expect(competing.status).toBe(1)
        expect(competing.stderr).toContain('Another command is updating your crontab')
        expect(crontab()).toBe(FOREIGN)
      } finally {
        installer.kill('SIGKILL')
        await exited
        write(release, '')
        if (disk.existsSync(ready))
          await expect.poll(() => disk.existsSync(done), { timeout: 5_000 }).toBe(true)
      }

      expect(await factory(['install'], { cwd: second, env })).toMatchObject({ status: 0 })
      expect(entries()).toEqual([
        expect.stringContaining(`cd '${project}' `),
        expect.stringContaining(`cd '${second}' `),
      ])
      expect(crontab()).toContain(FOREIGN)
    },
    20_000,
  )

  it('refuses to restore a timer removed during its reinstall (AC2–3, PR984-04)', async () => {
    write(store, FOREIGN)
    expect(await factory(['install'])).toMatchObject({ status: 0 })

    const reinstall = await duringInstallPreflight(async () => {
      expect(await factory(['uninstall'])).toMatchObject({ status: 0 })
    })

    expect(reinstall.status).toBe(1)
    expect(reinstall.stderr).toContain('timer changed')
    expect(crontab()).toBe(FOREIGN)
  })

  it('targets the main checkout from a worktree, including a CLI installed in it', async () => {
    const linked = join(root, 'linked')
    git(project, 'worktree', 'add', '-q', '--detach', linked)
    const cli = CLI_ENTRY.at(-1)!
    for (const checkout of [project, linked])
      link(dirname(cli), join(checkout, 'node_modules/pair'))
    const local = join(linked, 'node_modules/pair', cli.split('/').at(-1)!)
    const result = await factory(['install'], {
      cwd: linked,
      entry: [...CLI_ENTRY.slice(0, -1), local],
    })
    expect(result).toMatchObject({ status: 0 })
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toContain(`cd '${project}' `)
    expect(entries()[0]).toContain(`'${join(project, 'node_modules/pair')}/`)
    expect(entries()[0]).not.toContain(linked)
  })

  it('fires with the cron environment from a path needing escape, and the started line outlives tick (AC4)', async () => {
    project = createProject(`it's 100% "mine"`)
    write(
      join(project, FACTS),
      `if (process.argv[2] === 'whoami') console.log('{"login":"me"}')
else setTimeout(() => console.log('{"cards":[]}'), 1500)\n`,
    )
    expect(await factory(['install'])).toMatchObject({ status: 0 })
    const command = entries()[0]!.split(' ').slice(5).join(' ')
    await exec('/bin/sh', ['-c', command], {
      cwd: root,
      env: { HOME: root, LOGNAME: 'tester', PATH: '/usr/bin:/bin' },
    })
    const records = join(project, 'scratch/automation/factory')
    expect(disk.readFileSync(join(records, 'timer.log'))).toBe('nightly: started\n')
    const record = join(
      records,
      `${factoryLineKey({ file: join(project, FACTORY), line: 'nightly' })}.json`,
    )
    const start = () => JSON.parse(disk.readFileSync(record)).starts[0]
    expect(start().endedAt).toBeUndefined()
    await expect.poll(() => start().result, { timeout: 8_000 }).toBe('ok')
  }, 20_000)

  it('creates no entry for an invalid factory', async () => {
    write(join(project, FACTORY), 'lines: {}\n')
    const result = await factory(['install'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('demo.yaml:1')
    expect(crontab()).toBeUndefined()
  })

  it('leaves the crontab alone when it cannot be read', async () => {
    script('crontab', `[ "$1" = -l ] && { echo 'not allowed' >&2; exit 1; }; /bin/cat > '${store}'`)
    const result = await factory(['install'])
    expect(result).toMatchObject({ status: 1 })
    expect(result.stderr).toContain('not allowed')
    expect(crontab()).toBeUndefined()
  })
})

describe('factory uninstall (#929 AC3)', () => {
  it('removes only the entry of this repository and succeeds when none is installed', async () => {
    const second = createProject('two')
    write(store, FOREIGN)
    await factory(['install'], { cwd: second })
    const others = crontab()
    await factory(['install'])
    // A broken factory must not keep its timer running.
    write(join(project, FACTORY), 'lines: {}\n')

    const removed = await factory(['uninstall'])
    expect(removed).toMatchObject({ status: 0, stderr: '' })
    expect(removed.stdout).toContain('Removed')
    expect(crontab()).toBe(others)

    const repeated = await factory(['uninstall'])
    expect(repeated).toMatchObject({ status: 0, stderr: '' })
    expect(repeated.stdout).toContain('No timer is installed')
    expect(crontab()).toBe(others)
  })
})

describe('factory install preflight (#929 AC5)', () => {
  const secret = 'sk-live-secret'
  const configuration = (name: string, engine: string) =>
    write(
      join(project, `.pair/adoption/tech/configurations/${name}.yaml`),
      `version: 1\nname: ${name}\ndefaults: { engine: ${engine} }\n`,
    )
  const facts = (source: string) => write(join(project, FACTS), source)
  const noIdentity = `if (process.argv[2] === 'whoami') console.log('{"halt":"not-implemented"}')\nelse `

  it.each([
    ['missing', 'Install it'],
    ['logged out', 'gh auth login'],
  ])(
    'leaves crontab intact when the split code host CLI is %s (PR984-01)',
    async (state, remedy) => {
      write(
        join(project, '.pair/adoption/tech/way-of-working.md'),
        '- `pm-tool`: `filesystem`\n\n## Git Workflow\n\n- `code-host`: `github`\n',
      )
      disk.rmSync(join(project, FACTS))
      link(join(SHIPPED_SCRIPTS, 'workflow-facts.mjs'), join(project, FACTS))
      write(store, FOREIGN)
      if (state === 'missing') disk.rmSync(join(bin, 'gh'))
      else script('gh', 'exit 1')

      const result = await factory(['install'])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('gh')
      expect(result.stderr).toContain(remedy)
      expect(crontab()).toBe(FOREIGN)
    },
  )

  it('gives an install remedy when the tracker CLI is missing (PR984-02)', async () => {
    disk.rmSync(join(bin, 'gh'))
    disk.rmSync(join(project, FACTS))
    link(join(SHIPPED_SCRIPTS, 'workflow-facts.mjs'), join(project, FACTS))

    const result = await factory(['install'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Missing tool: gh. Install it')
    expect(result.stderr).not.toContain('Sign in')
    expect(crontab()).toBeUndefined()
  })

  it.each<[string, () => void, string[]]>([
    ['crontab is missing', () => disk.rmSync(join(bin, 'crontab')), ['crontab', 'Install cron']],
    ['an engine is missing', () => disk.rmSync(join(bin, 'claude')), ['claude', 'Install it']],
    [
      'the engine of a label tier is missing',
      () => {
        configuration('risky', 'codex')
        const workflows = { default: { tiers: { 'risk:red': 'risky' } } }
        write(
          join(project, 'pair.config.json'),
          JSON.stringify({ working_path: 'scratch', workflows }),
        )
      },
      ['codex', 'Install it'],
    ],
    [
      'an engine is logged out',
      () => script('claude', 'echo "private@example.com"; exit 1'),
      ['claude', 'claude auth login'],
    ],
    [
      'an engine is logged in through a variable only',
      () => script('claude', '[ -n "$ANTHROPIC_API_KEY" ]'),
      ['claude', 'claude auth login'],
    ],
    [
      'the tracker CLI is logged out',
      () => facts(`console.log('{"halt":"failed","detail":"run gh auth login"}')`),
      ['tracker', 'run gh auth login'],
    ],
    [
      'a tracker without an identity lookup refuses to read cards',
      () => facts(`${noIdentity}{ console.error('set LINEAR_API_KEY'); process.exit(1) }`),
      ['tracker', 'set LINEAR_API_KEY'],
    ],
  ])('creates no entry when %s', async (_, breakIt, expected) => {
    write(store, FOREIGN)
    breakIt()
    const { status, stdout, stderr } = await factory(['install'], {
      env: { ANTHROPIC_API_KEY: secret },
    })
    expect(status).toBe(1)
    for (const text of expected) expect(stderr).toContain(text)
    expect(stdout + stderr).not.toMatch(/sk-live-secret|private@example/)
    expect(crontab()).toBe(FOREIGN)
  })

  it('checks only what the timer starts and stores no secret', async () => {
    configuration('manual', 'codex')
    write(
      join(project, FACTORY),
      `${disk.readFileSync(join(project, FACTORY))}  hand: { workflow: quick, on: manual, configuration: manual }\n`,
    )
    facts(`${noIdentity}console.log('{"ids":[]}')`)
    const result = await factory(['install'], { env: { GH_TOKEN: secret } })
    expect(result).toMatchObject({ status: 0, stderr: '' })
    expect(entries()).toHaveLength(1)
    expect(crontab() + result.stdout).not.toContain(secret)
  })
})
