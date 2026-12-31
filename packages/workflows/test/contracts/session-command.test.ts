import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireCardLock, acquireRunLock } from '../../src/cli'
import { next, record, start } from '../../src/engine'
import { runSteps } from '../../src/host'
import {
  nextSession,
  openSession as openWorkflowSession,
  recordSession,
  stopSession,
} from '../../src/cli/session'
import { runHostProcess } from '../../src/worktree/host-process'

vi.mock('../../src/worktree/host-process', async load => {
  const actual = await load<typeof import('../../src/worktree/host-process')>()
  return { ...actual, runHostProcess: vi.fn(actual.runHostProcess) }
})

const repo = join(__dirname, '../../../..')
const script = '.claude/skills/pair-capability-workflow/scripts/workflow.mjs'
const workflowRuntime = '.claude/skills/pair-capability-workflow/scripts'
const workflowFile = '.pair/adoption/tech/workflows/quick.yaml'
const configFile = '.pair/adoption/tech/configurations/mine.yaml'
const adoptionFile = '.pair/adoption/tech/way-of-working.md'
const engineBin = '.pair/working/engine-bin'
const filesystemPm = '- `pm-tool`: `filesystem`\n'
const card = '42'
const title = 'Prepare release notes'
const runId = `quick-${card}`
const branch = `feature/US-${card}-prepare-release-notes`
const backlog = '.pair/adoption/product/backlog/03-user-stories'
const cardFile = `${backlog}/not-started/${card}.md`
const workflow = `version: 1
name: quick
steps:
  draft:
    kind: generic
    skill: pair-fixture-draft
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
  discuss:
    kind: generic
    skill: pair-fixture-discuss
    interactive: true
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
`
const configurationDefaults = `version: 1
name: mine
defaults: { engine: codex, model: gpt-5, effort: medium }
`
const configuration = `${configurationDefaults}steps:
  discuss: { effort: high }
`
const drafted = { status: 'ok', summary: 'Draft prepared' }
const discussed = { status: 'ok', summary: 'Discussion finished' }
const fenced = (result: unknown) =>
  `Step complete.\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\`\n`
const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`
const files = {
  existsSync,
  readFileSync: (path: string) => readFileSync(path, 'utf8'),
  mkdir,
  rename,
  writeFile,
}

let fixture: string
let main: string
let runDir: string
let worktree: string
const sessionProject = () => ({ main, cwd: main, scriptDir: dirname(join(main, script)) })

function write(path: string, value: string) {
  const file = join(main, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}

function git(...args: string[]) {
  return execFileSync('git', args, {
    cwd: main,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function commitFixture() {
  git('add', '.')
  git(
    '-c',
    'user.name=Pair Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Fixture',
  )
}

beforeAll(() => {
  // Prepare the committed repository once, then give each test its own copy.
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'pair-session-fixture-')))
  main = fixture
  git('init', '-b', 'main')
  write('.gitignore', '/worktrees/\n/.pair/working/\n')
  write('pair.config.json', JSON.stringify({ worktreeRoot: 'worktrees' }))
  write(adoptionFile, filesystemPm)
  write(cardFile, `# ${title}\n\n**Status**: Ready\n`)
  write(workflowFile, workflow)
  write(configFile, configuration)
  // Use the fixture's skill files without starting the developer's Codex app server.
  const codex = `${engineBin}/codex`
  write(codex, '#!/bin/sh\nexit 1\n')
  chmodSync(join(main, codex), 0o755)
  for (const directory of ['.claude/skills', '.agents/skills'])
    for (const skill of ['pair-fixture-draft', 'pair-fixture-discuss'])
      write(
        `${directory}/${skill}/SKILL.md`,
        `---\nname: ${skill}\ndescription: Fixture skill\n---\n`,
      )
  cpSync(join(repo, workflowRuntime), join(main, workflowRuntime), { recursive: true })
  const policy = '.pair/knowledge/assets/pr-state.sh'
  mkdirSync(dirname(join(main, policy)), { recursive: true })
  cpSync(join(repo, policy), join(main, policy))
  const control = '.claude/skills/pair-next/control-state.mjs'
  mkdirSync(dirname(join(main, control)), { recursive: true })
  cpSync(join(repo, control), join(main, control))
  mkdirSync(dirname(join(main, script)), { recursive: true })
  cpSync(join(repo, script), join(main, script))
  commitFixture()
})

beforeEach(() => {
  main = realpathSync(mkdtempSync(join(tmpdir(), 'pair-session-command-')))
  runDir = join(main, '.pair/working/runs', runId)
  worktree = join(main, 'worktrees', card)
  cpSync(fixture, main, { recursive: true })
  vi.stubEnv('PATH', [join(main, engineBin), process.env['PATH']].join(delimiter))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(main, { recursive: true, force: true })
})
afterAll(() => rmSync(fixture, { recursive: true, force: true }))

function invoke(args: string[], input?: string, cwd = main) {
  return spawnSync(process.execPath, [join(main, script), ...args], {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 5_000,
    env: {
      ...process.env,
      NODE_PATH: '',
    },
  })
}

function successful(args: string[], input?: string, cwd?: string): string {
  const result = invoke(args, input, cwd)
  expect(result.status, result.error?.message ?? (result.stderr || result.stdout)).toBe(0)
  return result.stdout
}

function openSession(args: string[], cwd?: string): ['--lease', string] {
  const opened = JSON.parse(successful(args, undefined, cwd)) as {
    runId: string
    lease: string
    worktree: string
  }
  expect(opened).toMatchObject({ runId, worktree, lease: expect.any(String) })
  expect(opened.lease).not.toBe('')
  return ['--lease', opened.lease]
}

async function openSessionForSetup(
  input: Parameters<typeof openWorkflowSession>[1],
): Promise<['--lease', string]> {
  const opened = await openWorkflowSession(sessionProject(), input)
  expect(opened).toMatchObject({ runId, worktree, lease: expect.any(String) })
  expect(opened.lease).not.toBe('')
  return ['--lease', opened.lease]
}

const readRun = (file: string) => readFileSync(join(runDir, file), 'utf8')

it('#696 AC-8: validates and previews effective settings without opening a run', () => {
  expect(
    JSON.parse(successful(['validate', 'quick', '--engine', 'codex', '--config', 'mine'])),
  ).toMatchObject({
    file: join(main, workflowFile),
    workflow: 'quick',
    configuration: 'mine',
    steps: [
      { id: 'draft', settings: { engine: 'codex', model: 'gpt-5', effort: 'medium' } },
      { id: 'discuss', settings: { engine: 'codex', model: 'gpt-5', effort: 'high' } },
    ],
    warnings: [],
  })
  expect(existsSync(dirname(runDir))).toBe(false)
  expect(git('worktree', 'list', '--porcelain')).not.toContain(`worktree ${worktree}\n`)
})

describe.each([
  { producer: 'claude', engine: 'claude', warnings: [] },
  {
    producer: 'claude',
    engine: 'codex',
    warnings: [
      expect.stringMatching(/steps\.discuss\.context.*'codex' differs from the preceding engine/),
    ],
  },
  {
    producer: 'opencode',
    engine: 'opencode',
    warnings: [
      expect.stringMatching(/steps\.discuss\.context.*'opencode' does not support resume/),
    ],
  },
])(
  'R760-06 (#698 AC-5): resume warnings for $producer to $engine',
  ({ producer, engine, warnings }) => {
    beforeEach(() => {
      write(workflowFile, workflow.replace('    interactive: true', '    context: resume'))
      write(
        configFile,
        `version: 1\nname: mine\ndefaults: { engine: ${producer} }\nsteps: { discuss: { engine: ${engine} } }\n`,
      )
    })

    it('validates with warnings before opening a run', () => {
      expect(JSON.parse(successful(['validate', 'quick', '--config', 'mine']))).toMatchObject({
        steps: [
          { id: 'draft', settings: { engine: producer } },
          { id: 'discuss', settings: { engine } },
        ],
        warnings,
      })
      expect(existsSync(dirname(runDir))).toBe(false)
    })

    it('starts with the expected warnings', () => {
      git('worktree', 'add', '-b', branch, worktree, 'main')
      const started = JSON.parse(
        successful(['start', 'quick', '--card', card, '--engine', producer, '--config', 'mine']),
      )
      expect(started.warnings).toEqual(warnings)
    })
  },
)

it('#696 AC-8: validates the mapped configuration from a staged non-Git project', () => {
  const staged = realpathSync(mkdtempSync(join(tmpdir(), 'pair-workflow-staged-')))
  try {
    for (const folder of ['.pair', '.claude', '.agents'])
      cpSync(join(main, folder), join(staged, folder), { recursive: true })
    writeFileSync(
      join(staged, 'pair.config.json'),
      JSON.stringify({ workflows: { quick: { configuration: 'mine' } } }),
    )

    expect(JSON.parse(successful(['validate', 'quick'], undefined, staged))).toMatchObject({
      file: join(staged, workflowFile),
      configuration: 'mine',
    })
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
})

it('#696 AC-8: rejects validation when a workflow requires a missing skill', () => {
  write(workflowFile, workflow.replace('pair-fixture-draft', 'pair-missing-skill'))

  const result = invoke(['validate', 'quick', '--engine', 'codex'])
  expect(result.status).toBe(1)
  expect(JSON.parse(result.stderr)).toMatchObject({
    error: expect.stringMatching(
      /workflow-invalid:[\s\S]*skill 'pair-missing-skill' is not installed/,
    ),
  })
})

it('R764-13 (#674 AC-2/5): validates only the direct skill in an installed plugin manifest path', () => {
  const config = join(main, 'claude-config')
  const plugin = 'claude-config/plugins/cache/market/manifest-pack/1.0.0'
  vi.stubEnv('CLAUDE_CONFIG_DIR', config)
  vi.stubEnv('CLAUDE_CODE_SIMPLE', '0')
  vi.stubEnv('CLAUDE_CODE_SAFE_MODE', '0')

  try {
    write('claude-config/settings.json', '{"enabledPlugins":{"manifest-pack@market":true}}')
    write(
      'claude-config/plugins/installed_plugins.json',
      JSON.stringify({
        version: 2,
        plugins: { 'manifest-pack@market': [{ scope: 'user', installPath: join(main, plugin) }] },
      }),
    )
    write(`${plugin}/.claude-plugin/plugin.json`, '{"name":"manifest-pack","skills":"./direct/"}')
    write(
      `${plugin}/direct/SKILL.md`,
      '---\nname: direct-renamed\ndescription: Direct skill\n---\n',
    )
    write(
      `${plugin}/direct/example/SKILL.md`,
      '---\nname: example-renamed\ndescription: Example\n---\n',
    )

    const args = ['validate', 'quick', '--engine', 'claude']
    write(
      workflowFile,
      namedWorkflow('  draft: { kind: generic, skill: manifest-pack:direct-renamed }\n'),
    )
    expect(JSON.parse(successful(args))).toMatchObject({
      steps: [{ id: 'draft', skill: 'manifest-pack:direct-renamed' }],
    })

    const missing = ['direct', 'example', 'example-renamed']
    const steps = missing.map(
      name => `  ${name}: { kind: generic, skill: manifest-pack:${name} }\n`,
    )
    write(workflowFile, namedWorkflow(steps.join('')))
    const result = invoke(args)
    expect(result.status, result.stderr || result.stdout).toBe(1)
    for (const name of missing)
      expect(result.stderr).toContain(
        `steps.${name}.skill: skill 'manifest-pack:${name}' is not installed`,
      )
  } finally {
    vi.unstubAllEnvs()
  }
})

function invokeClaudeSession(flags: string[], commands: string[][], launchDir = main) {
  write(
    'claude-launch.cjs',
    `const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const env = { ...process.env, NODE_PATH: '', CLAUDE_PID: String(process.pid),
  CLAUDE_CODE_SIMPLE: '0', CLAUDE_CODE_SAFE_MODE: '0',
  CLAUDE_PROJECT_DIR: process.cwd(), CLAUDE_CONFIG_DIR: join(__dirname, 'claude-config') }
const commands = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(commands.map(args => {
  const result = spawnSync(process.execPath, [${JSON.stringify(join(main, script))}, ...args],
    { cwd: __dirname, env, encoding: 'utf8', timeout: 5000 })
  return { status: result.status, stderr: result.stderr, stdout: result.stdout }
})))\n`,
  )

  const result = spawnSync(process.execPath, [join(main, 'claude-launch.cjs'), ...flags], {
    cwd: launchDir,
    encoding: 'utf8',
    timeout: 5_000,
    input: JSON.stringify(commands),
  })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

it('R764-14 (#674 AC-3/5): preflights a plugin loaded by the active Claude session', () => {
  const plugin = 'session plugin'
  const skill = 'session-pack:declared'
  write(`${plugin}/.claude-plugin/plugin.json`, '{"name":"session-pack","skills":"./direct"}')
  write(`${plugin}/direct/SKILL.md`, '---\nname: declared\ndescription: Session skill\n---\n')
  write(workflowFile, namedWorkflow('  draft: { kind: generic, skill: pair-fixture-draft }\n'))
  write(
    configFile,
    `${configurationDefaults.replace('codex, model: gpt-5', 'claude, model: sonnet')}steps:\n  draft: { skill: ${skill} }\n`,
  )
  write(
    'missing.yaml',
    'version: 1\nname: missing\nsteps:\n  draft: { kind: generic, skill: session-pack:absent }\n',
  )
  const [valid, started, missing] = invokeClaudeSession(
    ['--plugin-dir', plugin],
    [
      ['validate', 'quick', '--engine', 'claude', '--config', 'mine'],
      ['start', 'quick', '--card', card, '--engine', 'claude', '--config', 'mine'],
      ['validate', 'missing.yaml', '--engine', 'claude'],
    ],
  )
  expect(valid.status, valid.stderr).toBe(0)
  expect(JSON.parse(valid.stdout)).toMatchObject({ steps: [{ id: 'draft', skill }] })
  expect(started.status, started.stderr).toBe(0)
  expect(JSON.parse(started.stdout)).toMatchObject({ runId })
  expect(missing.status).toBe(1)
  expect(missing.stderr).toContain(
    "steps.draft.skill: skill 'session-pack:absent' is not installed",
  )
})

it.each([
  { flags: ['--add-dir', 'extra skills'], skill: 'extra-notes', available: true },
  { flags: ['--settings=session.json'], skill: 'session-pack:declared', available: true },
  { flags: ['--setting-sources', 'project'], skill: 'user-notes', available: false },
  { flags: ['--disable-slash-commands'], skill: 'pair-fixture-draft', available: false },
])(
  'R764-15 (#674 AC-2/3/5): honors Claude session options $flags',
  ({ flags, skill, available }) => {
    write('launch/extra skills/.claude/skills/extra-notes/SKILL.md', 'Extra notes skill')
    write('claude-config/skills/user-notes/SKILL.md', 'User notes skill')
    write('launch/session.json', '{"enabledPlugins":{"session-pack@market":true}}')
    write(
      'claude-config/plugins/installed_plugins.json',
      JSON.stringify({
        plugins: { 'session-pack@market': [{ scope: 'user', installPath: join(main, 'plugin') }] },
      }),
    )
    write('plugin/skills/declared/SKILL.md', 'Session skill')
    write('plugin/.claude-plugin/plugin.json', '{"name":"session-pack"}')
    write(workflowFile, namedWorkflow(`  draft: { kind: generic, skill: ${skill} }\n`))

    const commands = [['validate', 'quick', '--engine', 'claude']]
    if (available) commands.push(['start', 'quick', '--card', card, '--engine', 'claude'])
    const [validated, started] = invokeClaudeSession(flags, commands, join(main, 'launch'))
    expect(validated.status, validated.stderr).toBe(available ? 0 : 1)
    if (available) {
      expect(JSON.parse(validated.stdout)).toMatchObject({ steps: [{ id: 'draft', skill }] })
      expect(started.status, started.stderr).toBe(0)
    } else {
      expect(validated.stderr).toContain(`steps.draft.skill: skill '${skill}' is not installed`)
    }
  },
)

// #674 AC-2, R764-02: availability must follow the working directory in the packet.
it.each(['caller', 'worktree'])(
  'starts according to the card worktree when the skill exists only in the %s',
  where => {
    const skill = 'local-notes'
    git('worktree', 'add', '-b', branch, worktree, 'main')
    const prefix = where === 'worktree' ? `worktrees/${card}/` : ''
    write(`${prefix}.claude/skills/${skill}/SKILL.md`, 'Notes skill')
    write(workflowFile, namedWorkflow(`  notes: { kind: generic, skill: ${skill} }\n`))
    const args = ['start', 'quick', '--card', card, '--engine', 'claude']

    if (where === 'caller') {
      const result = invoke(args)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`steps.notes.skill: skill '${skill}' is not installed`)
      expect(existsSync(join(runDir, 'state.json'))).toBe(false)
    } else {
      const lease = openSession(args)
      expect(advance(lease)).toMatchObject({ ready: [{ id: 'notes', uses: skill, worktree }] })
    }
  },
)

it('#696 design §2: exposes serializable workflow kinds', () => {
  expect(JSON.parse(successful(['kinds']))).toMatchObject({
    generic: { name: 'generic', defaultInteractive: false },
  })
})

it('#696 design §2: lists project workflows and configurations by source', () => {
  expect(JSON.parse(successful(['list']))).toMatchObject({
    workflows: expect.arrayContaining([
      { name: 'quick', file: join(main, workflowFile), source: 'project' },
    ]),
    configurations: expect.arrayContaining([
      { name: 'mine', file: join(main, configFile), source: 'project' },
    ]),
  })
})

it('R764-04: expands an include with a Codex-only skill', () => {
  rmSync(join(main, '.claude/skills/pair-fixture-draft'), { recursive: true })
  write(
    'pair.config.json',
    JSON.stringify({
      asset_registries: { skills: { targets: [{ path: '.claude/skills', mode: 'canonical' }] } },
    }),
  )
  write(
    '.pair/adoption/tech/workflows/nested.yaml',
    'version: 1\nname: nested\nsteps:\n  included: { uses: quick }\n',
  )

  expect(JSON.parse(successful(['validate', 'nested', '--engine', 'codex']))).toMatchObject({
    steps: [{ id: 'included/draft', skill: 'pair-fixture-draft' }, { id: 'included/discuss' }],
  })
  expect(JSON.parse(successful(['expand', 'nested']))).toMatchObject({
    name: 'nested',
    steps: [{ id: 'included/draft', skill: 'pair-fixture-draft' }, { id: 'included/discuss' }],
  })
})

it.each(['validate', 'start'])('R764-06: %s rejects a Codex skill and workflow clash', command => {
  const name = 'pair-fixture-clash'
  write(
    'pair.config.json',
    JSON.stringify({
      worktreeRoot: 'worktrees',
      asset_registries: { skills: { targets: [{ path: '.claude/skills', mode: 'canonical' }] } },
    }),
  )
  write(`.agents/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Fixture skill\n---\n`)
  write(
    `.pair/adoption/tech/workflows/${name}.yaml`,
    `version: 1\nname: ${name}\nsteps:\n  draft: { kind: generic, skill: pair-fixture-draft }\n`,
  )
  write(workflowFile, namedWorkflow(`  included: { uses: ${name} }\n`))

  expect(JSON.parse(successful(['expand', 'quick']))).toMatchObject({
    steps: [{ id: 'included/draft' }],
  })
  commitFixture()
  const args = command === 'start' ? ['--card', card] : []
  const result = invoke([command, 'quick', '--engine', 'codex', ...args])
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(`steps.included.uses: workflow and skill name clash: ${name}`)
})

it.each(['caller', 'worktree'])(
  'R764-06: checks include clashes in the card worktree when the skill exists only in the %s',
  where => {
    const name = 'local-notes'
    git('worktree', 'add', '-b', branch, worktree, 'main')
    const prefix = where === 'worktree' ? `worktrees/${card}/` : ''
    write(`${prefix}.claude/skills/${name}/SKILL.md`, 'Notes skill')
    write(
      `.pair/adoption/tech/workflows/${name}.yaml`,
      `version: 1\nname: ${name}\nsteps:\n  draft: { kind: generic, skill: pair-fixture-draft }\n`,
    )
    write(workflowFile, namedWorkflow(`  included: { uses: ${name} }\n`))
    const args = ['start', 'quick', '--card', card, '--engine', 'claude']

    if (where === 'worktree') {
      const result = invoke(args)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`steps.included.uses: workflow and skill name clash: ${name}`)
      expect(existsSync(join(runDir, 'state.json'))).toBe(false)
    } else {
      const lease = openSession(args)
      expect(advance(lease)).toMatchObject({ ready: [{ id: 'included/draft', worktree }] })
    }
  },
)

it('#696 AC-1/AC-2/AC-5: advances a session run through the shipped script and resumes its frozen inputs', () => {
  const lease = openSession([
    'start',
    'quick',
    '--card',
    card,
    '--engine',
    'codex',
    '--config',
    'mine',
  ])
  expect(git('worktree', 'list', '--porcelain')).toContain(`worktree ${worktree}\n`)
  expect(acquireRunLock(runDir).kind).toBe('run-locked')
  const frozenWorkflow = readRun('workflow.yaml')
  const frozenConfig = readRun('configuration.yaml')
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    card,
    workflow: { name: 'quick', hash: hash(frozenWorkflow) },
    configuration: { hash: hash(frozenConfig) },
  })

  const first = JSON.parse(successful(['next', runId, ...lease]))
  expect(first).toMatchObject({
    run: 'running',
    ready: [
      {
        id: 'draft',
        message: expect.stringMatching(
          /pair-fixture-draft[\s\S]*- card: 42[\s\S]*fenced `json` block/,
        ),
        interactive: false,
        settings: { engine: 'codex', model: 'gpt-5', effort: 'medium' },
      },
    ],
  })
  expect(
    JSON.parse(
      successful(
        ['record', runId, 'draft', ...lease, '--result', '-', '--model', 'gpt-6-sol'],
        fenced(drafted),
      ),
    ),
  ).toMatchObject(drafted)
  expect(JSON.parse(readRun('steps/draft/result.json'))).toMatchObject(drafted)
  expect(readRun('steps/draft/output.log')).toBe(fenced(drafted))
  successful(['stop', runId, ...lease])

  writeFileSync(join(worktree, 'draft.local'), 'Retain local work')
  write(workflowFile, 'The authoring source changed.\n')
  write(configFile, 'The configuration source changed.\n')
  const resumed = openSession(['resume', runId, '--engine', 'codex'], worktree)
  expect(readFileSync(join(worktree, 'draft.local'), 'utf8')).toBe('Retain local work')
  const interactive = JSON.parse(successful(['next', runId, ...resumed], undefined, worktree)) as {
    ready: Array<{ message: string }>
  }
  expect(interactive).toMatchObject({
    run: 'running',
    ready: [
      {
        id: 'discuss',
        message: expect.stringContaining('pair-fixture-discuss'),
        interactive: true,
        settings: { engine: 'codex', model: 'gpt-5', effort: 'high' },
      },
    ],
  })
  expect(interactive.ready[0]?.message).not.toContain('Execution mode: unattended.')
  expect(
    JSON.parse(
      successful(['record', runId, 'discuss', ...resumed, '--result', '-'], fenced(discussed)),
    ),
  ).toMatchObject(discussed)
  expect(JSON.parse(successful(['next', runId, ...resumed]))).toMatchObject({
    run: 'done',
    ready: [],
  })
  expect(readRun('workflow.yaml')).toBe(frozenWorkflow)
  expect(readRun('configuration.yaml')).toBe(frozenConfig)
  const finalState = JSON.parse(readRun('state.json')) as { steps: Record<string, unknown> }
  expect(finalState).toMatchObject({
    steps: {
      draft: { state: 'ok', executions: 1, host: 'session', model: 'gpt-6-sol' },
      discuss: { state: 'ok', host: 'session' },
    },
  })
  expect(finalState.steps['discuss']).not.toHaveProperty('model')
  successful(['stop', runId, ...resumed])
  expect(existsSync(join(runDir, 'run.lock'))).toBe(false)
}, 15_000)

it('#706 AC-8: attributes executed steps to the wrapper host across resume', () => {
  write(
    workflowFile,
    namedWorkflow(
      '  draft: { kind: generic, skill: pair-fixture-draft }\n  second: { kind: generic, skill: pair-fixture-draft }\n',
    ),
  )
  const claude = ['--engine', 'claude', '--host', 'claude-workflow']
  const lease = openSession(['start', 'quick', '--card', card, ...claude])
  successful(['next', runId, ...lease])
  successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted))
  successful(['stop', runId, ...lease])
  const resumed = openSession(['resume', runId, ...claude])
  expect(advance(resumed)).toMatchObject({ ready: [{ id: 'second' }] })
  successful(['record', runId, 'second', ...resumed, '--result', '-'], fenced(drafted))
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: { draft: { host: 'claude-workflow' }, second: { host: 'claude-workflow' } },
  })
  successful(['stop', runId, ...resumed])
  expect(invoke(['resume', runId, '--engine', 'claude', '--host', 'other']).status).toBe(1)
}, 30_000)

const draftHandoff = 'The draft covers two release notes.'

async function recordDraft(
  [, token]: ['--lease', string],
  sessionId?: string,
  handoff = draftHandoff,
) {
  // Exercise the session APIs for setup and reserve CLI launches for the handoff assertions.
  const run = { dir: runDir, files }
  const project = sessionProject()
  expect(await nextSession(project, run, token, {})).toMatchObject({
    ready: [{ id: 'draft', attempt: 1 }],
  })
  const file = join(runDir, 'draft-result.txt')
  writeFileSync(file, fenced({ ...drafted, handoff }))
  await recordSession(project, run, token, { step: 'draft', file, sessionId })
}

function startContextSession(context: 'resume' | 'handoff', interactive = false) {
  git('worktree', 'add', '-b', branch, worktree, 'main')
  write(
    workflowFile,
    workflow
      .replace('interactive: true', `interactive: ${interactive}\n    context: ${context}`)
      .replace(
        'skill: pair-fixture-draft',
        `skill: pair-fixture-draft\n    interactive: ${interactive}`,
      ),
  )
  return openSessionForSetup({ workflow: 'quick', card, engine: 'codex' })
}

it.each([
  { context: 'subagent', sessionId: 'agent-draft-42', interactive: false },
  { context: 'main conversation', sessionId: 'conversation', interactive: true },
])(
  '#698 AC-4: continues the preceding $context in the same lease',
  async ({ sessionId, interactive }) => {
    const lease = await startContextSession('resume', interactive)
    await recordDraft(lease, sessionId)

    const { ready } = JSON.parse(successful(['next', runId, ...lease]))
    expect(ready).toMatchObject([
      {
        id: 'discuss',
        attempt: 1,
        inputs: { card },
        interactive,
        resumeSessionId: sessionId,
        message: expect.stringContaining(`- card: ${card}`),
      },
    ])
    expect(ready[0].message).not.toContain(draftHandoff)
    expect(ready[0]).not.toHaveProperty('handoff')
    expect(JSON.parse(readRun('state.json')).steps.discuss).not.toHaveProperty('contextFallback')
  },
)

it('#698 AC-4: replaces an unavailable continuation with handoff on the same attempt', async () => {
  const lease = await startContextSession('resume')
  const sessionId = 'agent-draft-42'
  await recordDraft(lease, sessionId)
  expect(JSON.parse(successful(['next', runId, ...lease]))).toMatchObject({
    ready: [{ id: 'discuss', attempt: 1, resumeSessionId: sessionId }],
  })

  const result = invoke(['next', runId, ...lease, '--fallback-handoff'])
  expect(result.status, result.stderr).toBe(0)
  const { ready } = JSON.parse(result.stdout)
  expect(ready).toMatchObject([
    { id: 'discuss', attempt: 1, inputs: { card }, message: expect.stringContaining(draftHandoff) },
  ])
  expect(ready[0]).not.toHaveProperty('resumeSessionId')
  expect(result.stderr).toMatch(/handoff/i)
  successful(['record', runId, 'discuss', ...lease, '--result', '-'], fenced(discussed))
  expect(JSON.parse(readRun('state.json')).steps.discuss).toMatchObject({
    state: 'ok',
    executions: 1,
    contextFallback: expect.stringMatching(/\S/),
  })
}, 20_000)

it.each([
  { context: 'no handle was recorded', reopen: false },
  { context: 'an interrupted attempt reopened under a new lease', reopen: true },
])(
  '#698 AC-4: falls back to handoff when $context',
  async ({ reopen }) => {
    const firstLease = await startContextSession('resume')
    const sessionId = 'agent-draft-42'
    await recordDraft(firstLease, reopen ? sessionId : undefined)
    if (reopen) {
      expect(JSON.parse(successful(['next', runId, ...firstLease]))).toMatchObject({
        ready: [{ id: 'discuss', attempt: 1, resumeSessionId: sessionId }],
      })
      successful(['stop', runId, ...firstLease])
    }
    const lease = reopen ? openSession(['resume', runId, '--engine', 'codex']) : firstLease
    const attempt = reopen ? 2 : 1

    const result = invoke(['next', runId, ...lease])
    expect(result.status, result.stderr).toBe(0)
    const { ready } = JSON.parse(result.stdout)
    expect(ready).toMatchObject([
      { id: 'discuss', attempt, inputs: { card }, message: expect.stringContaining(draftHandoff) },
    ])
    expect(ready[0]).not.toHaveProperty('resumeSessionId')
    expect(JSON.parse(readRun('state.json')).steps.discuss).toMatchObject({
      executions: attempt,
      contextFallback: expect.stringMatching(/\S/),
    })
    expect(result.stderr).toMatch(/handoff/i)
  },
  20_000,
)

it('#698 AC-4 control: dispatches an explicit handoff without a fallback', async () => {
  const lease = await startContextSession('handoff')
  await recordDraft(lease)

  const { ready } = JSON.parse(successful(['next', runId, ...lease]))
  expect(ready).toMatchObject([
    { id: 'discuss', attempt: 1, inputs: { card }, message: expect.stringContaining(draftHandoff) },
  ])
  expect(JSON.parse(readRun('state.json')).steps.discuss).not.toHaveProperty('contextFallback')
})

it.each(['handoff', 'resume'] as const)(
  'R760-02 (#698 AC-2): records rejected prose and continues from %s',
  async context => {
    write(
      workflowFile,
      workflow.replace(
        '    interactive: true\n    escalate: { failed: stop, blocked: stop, needs-decision: stop }',
        `    context: ${context}\n    escalate: { failed: continue, blocked: stop, needs-decision: stop }`,
      ) +
        `  recover:
    kind: generic
    skill: pair-fixture-discuss
    context: fresh
    escalate: { failed: stop, blocked: stop, needs-decision: stop }
`,
    )
    const lease = openSession(['start', 'quick', '--card', card, '--engine', 'codex'])
    await recordDraft(lease, 'agent-draft-42', 'See $(release-notes.md) for the draft.')
    const advance = ['next', runId, ...lease]
    if (context === 'resume') {
      expect(JSON.parse(successful(advance))).toMatchObject({
        ready: [{ id: 'discuss', attempt: 1, resumeSessionId: 'agent-draft-42' }],
      })
    }

    const rejected = successful(context === 'resume' ? [...advance, '--fallback-handoff'] : advance)
    expect(JSON.parse(rejected)).toMatchObject({
      ready: [],
      events: [{ step: 'discuss', state: 'failed', reason: 'unsafe-value' }],
    })
    expect(rejected).not.toContain('release-notes.md')
    expect(JSON.parse(readRun('state.json')).steps.discuss).toMatchObject({
      state: 'failed',
      executions: 1,
      reason: 'unsafe-value',
    })
    expect(JSON.parse(successful(advance))).toMatchObject({
      ready: [{ id: 'recover', attempt: 1 }],
    })
  },
)

it('R760-05 (#698 AC-4): leaves handoff validation to the receiving engine', async () => {
  git('worktree', 'add', '-b', branch, worktree, 'main')
  write(workflowFile, workflow.replace('    interactive: true', '    context: resume'))
  write(
    configFile,
    'version: 1\nname: mine\ndefaults: { engine: claude }\nsteps: { discuss: { engine: codex } }\n',
  )
  const claude = await openSessionForSetup({
    workflow: 'quick',
    card,
    engine: 'claude',
    config: 'mine',
  })
  await recordDraft(claude, 'agent-draft-42', 'See $(release-notes.md) for the draft.')

  const run = { dir: runDir, files }
  const transfer = await nextSession(sessionProject(), run, claude[1], {})
  expect(transfer).toMatchObject({
    ready: [{ id: 'discuss', settings: { engine: 'codex' } }],
    events: [],
  })
  expect(transfer.ready[0]).not.toHaveProperty('message')
  expect(JSON.stringify(transfer)).not.toContain('release-notes.md')
  await stopSession(main, run, claude[1])

  const codex = await openSessionForSetup({ runId, engine: 'codex' })
  expect(JSON.parse(successful(['next', runId, ...codex]))).toMatchObject({
    ready: [],
    events: [{ step: 'discuss', state: 'failed', reason: 'unsafe-value' }],
  })
})

async function seedHeadlessRun() {
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: workflow }, { card })
  await next(run)
  await record(run, 'draft', drafted, { host: 'pair-run', model: 'gpt-5' })
  await next(run)
  git('worktree', 'add', '-b', branch, worktree, 'main')
}

it('#696 AC-4: refuses to resume a run held by the live headless lock', async () => {
  await seedHeadlessRun()
  const lock = acquireRunLock(runDir)
  if (lock.kind !== 'acquired') throw new Error(`Fixture could not acquire ${runId}`)
  try {
    const saved = readRun('state.json')
    const result = invoke(['resume', runId, '--engine', 'codex'])
    expect(result.status).toBe(1)
    expect(result.stderr || result.stdout).toContain('run-locked')
    expect(readRun('state.json')).toBe(saved)
  } finally {
    lock.release()
  }
})

it('#696 AC-4: takes over an orphaned headless run and relaunches its interrupted step', async () => {
  await seedHeadlessRun()
  const owner = spawnSync(process.execPath, ['-e', ''], { timeout: 5_000 })
  expect(owner.status).toBe(0)
  writeFileSync(
    join(runDir, 'run.lock'),
    JSON.stringify({ pid: owner.pid, host: hostname(), startedAt: new Date().toISOString() }),
  )

  const lease = openSession(['resume', runId, '--engine', 'codex'])
  expect(JSON.parse(successful(['next', runId, ...lease]))).toMatchObject({
    run: 'running',
    ready: [{ id: 'discuss', attempt: 2 }],
  })
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: {
      draft: { state: 'ok', executions: 1, host: 'pair-run', model: 'gpt-5' },
      discuss: { state: 'running', executions: 2 },
    },
  })
  successful(['stop', runId, ...lease])
})

it.each([0, 1])(
  '#704 AC-2/AC-4 and #696 AC-4: recovers a headless fault with %i retries on session takeover',
  async retries => {
    const text = workflow.replace(
      'skill: pair-fixture-draft',
      `skill: pair-fixture-draft\n    retries: ${retries}`,
    )
    await start(
      { dir: runDir, files },
      { file: join(main, workflowFile), text },
      {
        card,
        configuration: { text: `${configurationDefaults}telemetry: true\n` },
      },
    )
    const hostFiles = {
      ...files,
      async rename(from: string, to: string) {
        await files.rename(from, to)
        if (
          to === join(runDir, 'state.json') &&
          JSON.parse(readRun('state.json')).steps.draft.attempts?.length
        )
          throw new Error('interrupted after fault')
      },
    }
    await expect(
      runSteps(
        {
          id: 'pair-run',
          files: hostFiles,
          style: 'instruction',
          isSafeText: () => true,
          launch: async () => ({
            model: 'observed-model',
            fault: {
              kind: 'crash',
              detail: 'agent exited',
              exitCode: 1,
              signal: null,
              elapsedMs: 12,
              stderrTail: [],
            },
          }),
        },
        runDir,
        { host: 'pair-run', settings: () => ({ engine: 'headless-engine' }) },
      ),
    ).rejects.toThrow('interrupted after fault')
    git('worktree', 'add', '-b', branch, worktree, 'main')

    const ledger = join(runDir, 'telemetry.jsonl')
    if (retries === 0) mkdirSync(ledger)
    const lease = openSession(['resume', runId, '--engine', 'codex'])
    if (retries === 0) rmSync(ledger, { recursive: true })
    const selected = JSON.parse(successful(['next', runId, ...lease]))
    if (retries === 0) {
      expect(selected).toMatchObject({
        run: 'parked',
        ready: [],
        events: [{ step: 'draft', state: 'blocked', reason: 'fault' }],
      })
      expect(JSON.parse(readRun('state.json')).steps.draft).toMatchObject({
        state: 'blocked',
        host: 'pair-run',
        model: 'observed-model',
        executions: 1,
        attempts: [{ attempt: 1, kind: 'crash' }],
      })
    } else expect(selected).toMatchObject({ run: 'running', ready: [{ id: 'draft' }] })
    expect(readTelemetry().filter(row => (row as { type: string }).type === 'step')).toEqual([
      expect.objectContaining({
        host: 'pair-run',
        engine: 'headless-engine',
        model: 'observed-model',
        attempt: 1,
        tokens: expect.objectContaining({ read: { value: null, source: 'unknown' } }),
        diagnosis: expect.objectContaining({ kind: 'crash', elapsedMs: 12 }),
      }),
    ])
  },
)

it.each([
  ['timeout-minutes: 1', 'timeout-minutes'],
  ['retries: 0', 'retries'],
  ['interactive: true, timeout-minutes: 1, retries: 2', 'timeout-minutes, retries'],
])('#704 F16: session dispatch discloses headless process controls for %s', (keys, described) => {
  const lease = startWorkflow(`  draft: { kind: generic, skill: pair-fixture-draft, ${keys} }\n`)
  for (let n = 0; n < 2; n++) {
    const result = invoke(['next', runId, ...lease])
    expect(JSON.parse(result.stdout)).toMatchObject({ ready: [{ id: 'draft', attempt: 1 }] })
    expect(result.stderr).toContain(`draft: ${described} apply only to pair-cli run`)
  }
})

it.each([
  [
    'complete',
    'done',
    '  draft: { kind: generic, skill: pair-fixture-draft, retries: 0, escalate: { blocked: continue } }',
  ],
  ...(['fail', 'escalate'] as const).map(policy => [
    policy === 'fail' ? 'failed' : 'parked',
    policy === 'fail' ? 'failed' : 'parked',
    `  rounds:\n    kind: loop\n    until: draft\n    max: 1\n    on-max: ${policy}\n    steps:\n      draft: { kind: generic, skill: pair-fixture-draft, retries: 0, escalate: { blocked: continue } }`,
  ]),
])(
  '#704 F17: reconciles terminal %s on open and preserves the closing record across reopens',
  async (disposition, status, steps) => {
    const text = namedWorkflow(steps + '\n')
    const run = { dir: runDir, files }
    await start(
      run,
      { file: join(main, workflowFile), text },
      { card, configuration: { text: `${configurationDefaults}telemetry: true\n` } },
    )
    const hostFiles = {
      ...files,
      async rename(from: string, to: string) {
        await files.rename(from, to)
        if (to !== join(runDir, 'state.json')) return
        const saved = JSON.parse(readRun('state.json')).steps
        if (saved.draft?.state === 'blocked' || saved.rounds?.state === 'exhausted')
          throw new Error('interrupted after terminal settlement')
      },
    }
    await expect(
      runSteps(
        {
          id: 'pair-run',
          files: hostFiles,
          style: 'instruction',
          isSafeText: () => true,
          launch: async () => ({
            model: 'observed-model',
            fault: {
              kind: 'crash',
              detail: 'agent exited',
              exitCode: 1,
              signal: null,
              elapsedMs: 12,
              stderrTail: [],
            },
          }),
        },
        runDir,
        { host: 'pair-run', settings: () => ({ engine: 'headless-engine' }) },
      ),
    ).rejects.toThrow('interrupted after terminal settlement')
    if (disposition !== 'complete') git('worktree', 'add', '-b', branch, worktree, 'main')
    let log: string | undefined
    for (let n = 0; n < 2; n++) {
      const opened =
        n === 0
          ? JSON.parse(successful(['resume', runId, '--engine', 'codex']))
          : await openWorkflowSession(sessionProject(), { runId, engine: 'codex' })
      expect(opened.status).toBe(disposition)
      const rows = readTelemetry()
      expect(rows).toEqual([
        expect.objectContaining({
          attempt: 1,
          host: 'pair-run',
          engine: 'headless-engine',
          model: 'observed-model',
          diagnosis: expect.objectContaining({ kind: 'crash', elapsedMs: 12 }),
        }),
        expect.objectContaining({ type: 'run', status, steps: 1, durationMs: 12 }),
      ])
      expect(rows[0]).not.toHaveProperty('effort')
      if (log !== undefined) expect(readRetainedLedger()).toBe(log)
      log = readRetainedLedger()
      await stopSession(main, run, opened.lease)
    }
  },
  15_000,
)

it('#696 AC-1/AC-4: resumes a completed headless run without recreating its worktree', async () => {
  await seedHeadlessRun()
  const run = { dir: runDir, files }
  await record(run, 'discuss', discussed, { host: 'pair-run' })
  expect(await next(run)).toMatchObject({ run: 'done', ready: [] })
  git('worktree', 'remove', worktree)
  const outcomes = ['state.json', 'steps/draft/result.json', 'steps/discuss/result.json']
  const saved = outcomes.map(readRun)

  const opened = JSON.parse(successful(['resume', runId, '--engine', 'codex'])) as {
    lease: string
  }

  expect(opened).toMatchObject({ runId, status: 'complete' })
  successful(['stop', runId, '--lease', opened.lease])
  expect(outcomes.map(readRun)).toEqual(saved)
  expect(existsSync(worktree)).toBe(false)
  expect(git('worktree', 'list', '--porcelain')).not.toContain(`worktree ${worktree}\n`)
})

const namedWorkflow = (steps: string) => `version: 1\nname: quick\nsteps:\n${steps}`

function startWorkflow(steps: string) {
  write(workflowFile, namedWorkflow(steps))
  return openSession(['start', 'quick', '--card', card, '--engine', 'codex'])
}

const advance = (lease: string[]) => JSON.parse(successful(['next', runId, ...lease])) as unknown

function startTelemetrySession(enabled: boolean) {
  write(workflowFile, namedWorkflow('  draft: { kind: generic, skill: pair-fixture-draft }\n'))
  write(configFile, `${configurationDefaults}telemetry: ${String(enabled)}\n`)
  const lease = openSession([
    'start',
    'quick',
    '--card',
    card,
    '--engine',
    'codex',
    '--config',
    'mine',
  ])
  write(configFile, `${configurationDefaults}telemetry: ${String(!enabled)}\n`)
  return lease
}

const readRetainedLedger = () => {
  const { instanceId } = JSON.parse(readRun('state.json')) as { instanceId: string }
  return readFileSync(
    join(main, '.pair/working/telemetry', `${runId}--${instanceId}.jsonl`),
    'utf8',
  )
}

const readTelemetry = () =>
  readRetainedLedger()
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as unknown)

it('R764-10 (#674 AC-2/5): checks remaining skills when resuming under another engine', async () => {
  const skillFile = (name: string) => `---\nname: ${name}\ndescription: Fixture skill\n---\n`
  git('worktree', 'add', '-b', branch, worktree, 'main')
  for (const name of ['completed-claude-skill', 'remaining-skill'])
    write(`worktrees/${card}/.claude/skills/${name}/SKILL.md`, skillFile(name))
  const source = namedWorkflow(
    '  draft: { kind: generic, skill: completed-claude-skill }\n' +
      '  discuss: { kind: generic, skill: remaining-skill }\n',
  )
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: source }, { card })
  expect(await next(run)).toMatchObject({ ready: [{ id: 'draft' }] })
  await record(run, 'draft', drafted, { host: 'session', engine: 'claude' })
  write(workflowFile, 'The authoring source changed.\n')

  const state = readRun('state.json')
  const args = ['resume', runId, '--engine', 'codex']
  const rejected = invoke(args)
  expect(rejected.status).toBe(1)
  expect(rejected.stderr).toContain(
    "steps.discuss.skill: skill 'remaining-skill' is not installed for engine 'codex'",
  )
  expect(readRun('state.json')).toBe(state)

  write(`worktrees/${card}/.agents/skills/remaining-skill/SKILL.md`, skillFile('remaining-skill'))
  const resumed = openSession(args)
  expect(advance(resumed)).toMatchObject({
    ready: [{ id: 'discuss', uses: 'remaining-skill', worktree, settings: { engine: 'codex' } }],
  })
})

it('R764-05 (#674 AC-7): sends Claude a slash invocation and meters the same text', () => {
  write(
    workflowFile,
    namedWorkflow(
      '  draft: { kind: generic, skill: pair-fixture-draft, args: { mode: strict } }\n',
    ),
  )
  write(configFile, 'version: 1\nname: mine\ndefaults: { engine: claude }\ntelemetry: true\n')
  const lease = openSession([
    'start',
    'quick',
    '--card',
    card,
    '--engine',
    'claude',
    '--config',
    'mine',
  ])
  const { ready } = advance(lease) as { ready: [{ message: string }] }
  const [{ message }] = ready
  expect(message.split('\n')[0]).toBe('/pair-fixture-draft mode=strict')

  successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted))
  expect(readTelemetry()[0]).toMatchObject({
    step: 'draft',
    engine: 'claude',
    tokens: { read: { value: Math.ceil(message.length / 4), source: 'estimated' } },
  })
})

it.each(['measured', 'estimated'] as const)('#696 AC-10: records %s session usage', source => {
  const lease = startTelemetrySession(true)
  const launch = advance(lease) as { ready: [{ message: string; attempt: number }] }
  expect(launch).toMatchObject({ ready: [{ id: 'draft', attempt: 1 }] })
  const [{ message, attempt }] = launch.ready
  const final = fenced(drafted)
  const usage = { read: 113, cached: 17, written: 29 }
  expect(
    JSON.parse(
      successful(
        [
          'record',
          runId,
          'draft',
          ...lease,
          '--attempt',
          String(attempt),
          '--result',
          '-',
          '--model',
          'gpt-6-sol',
          ...(source === 'measured' ? ['--usage', JSON.stringify(usage)] : []),
        ],
        final,
      ),
    ),
  ).toMatchObject(drafted)

  const identity = { schema: 2, run: runId, workflow: 'quick', card }
  const tokens = {
    read: { value: source === 'measured' ? usage.read : Math.ceil(message.length / 4), source },
    cached:
      source === 'measured' ? { value: usage.cached, source } : { value: null, source: 'unknown' },
    written: { value: source === 'measured' ? usage.written : Math.ceil(final.length / 4), source },
  }
  const steps = readTelemetry()
  expect(steps).toMatchObject([
    {
      ...identity,
      type: 'step',
      step: 'draft',
      kind: 'generic',
      uses: 'pair-fixture-draft',
      host: 'session',
      engine: 'codex',
      model: 'gpt-6-sol',
      effort: 'medium',
      attempt: 1,
      status: 'ok',
      durationMs: expect.any(Number),
      tokens,
      ...(source === 'estimated' && { estimate: 'lower-bound-from-text' }),
    },
  ])
  if (source === 'measured') expect(steps[0]).not.toHaveProperty('estimate')

  expect(advance(lease)).toMatchObject({ run: 'done', ready: [] })
  expect(readTelemetry()).toMatchObject([
    ...steps,
    {
      ...identity,
      type: 'run',
      status: 'done',
      steps: 1,
      durationMs: expect.any(Number),
      tokens: {
        ...tokens,
        cached: {
          ...tokens.cached,
          ...(source === 'estimated' && { unknown: ['draft#1'] }),
        },
      },
    },
  ])
})

it('#696 AC-10: leaves telemetry unwritten when frozen configuration disables it', () => {
  const lease = startTelemetrySession(false)
  expect(advance(lease)).toMatchObject({ ready: [{ id: 'draft', attempt: 1 }] })
  expect(
    JSON.parse(successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted))),
  ).toMatchObject(drafted)
  expect(advance(lease)).toMatchObject({ run: 'done', ready: [] })
  expect(existsSync(join(main, '.pair/working/telemetry'))).toBe(false)
})

it('#797 AC1–AC2: retains session records across resume and restart in a custom working area', () => {
  write('pair.config.json', JSON.stringify({ worktreeRoot: 'worktrees', working_path: 'scratch' }))
  const telemetry = join(main, 'scratch/telemetry')
  const lease = startTelemetrySession(true)
  expect(advance(lease)).toMatchObject({ ready: [{ id: 'draft' }] })
  successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted))
  successful(['stop', runId, ...lease])
  const [first] = readdirSync(telemetry)
  const resumed = JSON.parse(successful(['resume', runId, '--engine', 'codex'])) as {
    lease: string
  }
  successful(['stop', runId, '--lease', resumed.lease])
  expect(readdirSync(telemetry)).toEqual([first])
  write(configFile, `${configurationDefaults}telemetry: true\n`)
  const restart = openSession([
    'start',
    'quick',
    '--card',
    card,
    '--engine',
    'codex',
    '--config',
    'mine',
    '--restart',
  ])
  expect(advance(restart)).toMatchObject({ ready: [{ id: 'draft' }] })
  successful(['record', runId, 'draft', ...restart, '--result', '-'], fenced(drafted))
  expect(advance(restart)).toMatchObject({ run: 'done' })
  expect(readdirSync(telemetry)).toHaveLength(2)
  rmSync(runDir, { recursive: true })
  expect(readFileSync(join(telemetry, first!), 'utf8')).toContain('"step":"draft"')
}, 15_000)

it('R754-08 / AC-7 and AC-9: reports the gate start before it finishes in the worktree', async () => {
  const ready = '.pair/working/gate-start-observed'
  write(
    'fixture-gate.cjs',
    `const { existsSync, watch } = require('node:fs')
const { dirname } = require('node:path')
const path = process.argv[2]
const observer = watch(dirname(path), finish)
const timeout = setTimeout(() => {
  observer.close()
  process.exitCode = 1
}, 2500)
function finish() {
  if (!existsSync(path)) return
  clearTimeout(timeout)
  observer.close()
}
finish()
`,
  )
  write(
    adoptionFile,
    `${filesystemPm}
### Custom Gate Registry

| Key | Command | Target |
| --- | --- | --- |
| fixture-gate | node fixture-gate.cjs '${join(main, ready)}' && mkdir -p .pair/working && pwd > .pair/working/gate.cwd | pr |
`,
  )
  commitFixture()
  const lease = startWorkflow(`  verify:
    kind: gate
    with: { gates: ['target:pr'] }
`)

  const child = spawn(process.execPath, [join(main, script), 'next', runId, ...lease], {
    cwd: main,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let progress = ''
  const started = { event: { step: 'verify', kind: 'gate', state: 'running' } }
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk
  })
  child.stderr.setEncoding('utf8').on('data', chunk => {
    progress += chunk
    if (progress.includes('"state":"running"')) write(ready, 'observed')
  })
  expect(await once(child, 'close')).toEqual([0, null])
  expect(
    progress
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line)),
  ).toContainEqual(expect.objectContaining({ event: expect.objectContaining(started.event) }))
  expect(JSON.parse(output)).toMatchObject({
    ready: [],
    events: [{ step: 'verify', state: 'ok', summary: expect.any(String) }],
  })
  expect(readFileSync(join(worktree, '.pair/working/gate.cwd'), 'utf8').trim()).toBe(worktree)
  expect(advance(lease)).toMatchObject({ run: 'done', ready: [] })
})

it.each([
  { name: 'skips a step whose live card no longer matches when', label: '', ready: 'discuss' },
  {
    name: 'launches a step whose live card still matches when',
    label: '**Labels**: ready-for-notes\n',
    ready: 'draft',
  },
])('#696 AC-9: $name', ({ label, ready }) => {
  const markdown = `# ${title}\n\n**Status**: Ready\n`
  write(cardFile, `${markdown}**Labels**: ready-for-notes\n`)
  commitFixture()
  const lease = startWorkflow(`  draft:
    kind: generic
    skill: pair-fixture-draft
    when: { has: [ready-for-notes] }
  discuss:
    kind: generic
    skill: pair-fixture-discuss
`)
  write(cardFile, `${markdown}${label}`)

  const skipped = ready === 'discuss'
  expect(advance(lease)).toMatchObject({
    run: 'running',
    ready: [{ id: ready }],
    ...(skipped && { events: [{ step: 'draft', state: 'skipped', summary: expect.any(String) }] }),
  })
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: { ...(skipped && { draft: { state: 'skipped' } }), [ready]: { state: 'running' } },
  })
})

it('#696 AC-9: a failed post-step gate overrides the agent success', () => {
  const lease = startWorkflow(`  draft:
    kind: generic
    skill: pair-fixture-draft
    gates: ['command:test -f release-notes.md']
`)
  write('release-notes.md', 'Only in the main checkout')
  expect(advance(lease)).toMatchObject({ ready: [{ id: 'draft', attempt: 1 }] })
  expect(
    JSON.parse(successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted))),
  ).toMatchObject({ status: 'failed', reason: 'gate-failed: command:test -f release-notes.md' })
  expect(advance(lease)).toMatchObject({ run: 'failed', ready: [] })
})

const codeState = '.pair/working/fixture-code.json'
const approver = 'release-maintainer'
const pr = 14
const mergeCommit = 'c'.repeat(40)
const question = 'Approve the release notes PR?'
const approvalStep = `  consent:
    kind: approval
    with: { question: ${question} }
`

function installCodeHost(permission: 'read' | 'write', prBranch = branch) {
  write(adoptionFile, `${filesystemPm}\n## Git Workflow\n\n- \`code-host\`: \`fixture-code\`\n`)
  write(
    `${workflowRuntime}/host/fixture-code.mjs`,
    `import { readFileSync, writeFileSync } from 'node:fs'
import { defineAdapter, REQUIRED_METHODS } from './adapter-kit.mjs'

const path = ${JSON.stringify(join(main, codeState))}
const state = () => JSON.parse(readFileSync(path, 'utf8'))

export default defineAdapter({
  id: 'fixture-code',
  binaries: [],
  create: () => ({
    ...Object.fromEntries(REQUIRED_METHODS.map(method => [method, () => {
      throw new Error('Unexpected fixture code host call: ' + method)
    }])),
    workflowPr: () => ${pr},
    prHead: () => state().head,
    workflowPrDetails: () => ({
      pr: ${pr},
      head: state().head,
      merged: state().merges.length > 0,
      mergeCommit: state().mergeCommit ?? ${JSON.stringify(mergeCommit)},
      branch: ${JSON.stringify(prBranch)},
      base: 'main',
      baseSha: state().head,
      headRepository: 'fixture/pair',
      baseRepository: 'fixture/pair',
      headRepositoryUrl: 'https://example.test/fixture/pair.git',
      baseRepositoryUrl: 'https://example.test/fixture/pair.git',
      author: 'release-author',
    }),
    workflowRepositoryMatches: ({ repository, url }) => url === 'https://example.test/' + repository + '.git',
    workflowBaseUpdate: ({ details }) => details ? { status: 'required', baseSha: state().head } : 'required',
    workflowCi: ({ sha, base }) => sha === state().head && base === 'main' ? 'green' : 'pending',
    readLabels: () => ['risk:green'],
    workflowReviews: () => [],
    workflowReviewIdentity: () => 'review-bot',
    workflowActor: () => ({ login: ${JSON.stringify(approver)}, human: true }),
    readPermission: ({ user }) => user === ${JSON.stringify(approver)} ? state().permission : 'none',
    merge(input) {
      const saved = state()
      writeFileSync(path, JSON.stringify({ ...saved, merges: [...saved.merges, input] }))
    },
    deleteBranch: () => ({ deleted: true }),
  }),
})
`,
  )
  commitFixture()
  const head = git('rev-parse', 'HEAD').trim()
  write(codeState, JSON.stringify({ head, permission, merges: [] }))
  return head
}

it('#696 AC-1/AC-4: resumes on the registered worktree from the linked PR branch', async () => {
  const prBranch = 'release/notes'
  installCodeHost('write', prBranch)
  git('worktree', 'add', '-b', prBranch, worktree, 'main')
  await start({ dir: runDir, files }, { file: join(main, workflowFile), text: workflow }, { card })

  const gh = '.pair/working/bin/gh'
  write(gh, '#!/bin/sh\nexit 1\n')
  chmodSync(join(main, gh), 0o755)
  vi.stubEnv('PATH', [dirname(join(main, gh)), process.env['PATH']].join(delimiter))
  try {
    const lease = openSession(['resume', runId, '--engine', 'codex'])
    expect(git('-C', worktree, 'branch', '--show-current').trim()).toBe(prBranch)
    successful(['stop', runId, ...lease])
  } finally {
    vi.unstubAllEnvs()
  }
})

async function sessionAtAlignment(afterAlign = '', resolver?: string) {
  const head = installCodeHost('write')
  git('remote', 'add', 'origin', 'https://example.test/fixture/pair.git')
  git('worktree', 'add', '-b', branch, worktree, 'main')
  write(
    'worktrees/42/.agents/skills/pair-capability-align-pr/SKILL.md',
    '---\nname: pair-capability-align-pr\ndescription: Align the pull request\n---\nAlign the pull request.',
  )
  if (afterAlign)
    write(
      'worktrees/42/.agents/skills/pair-capability-resolve-conflicts/SKILL.md',
      'Resolve conflicts.',
    )
  const source = namedWorkflow(`  implement: { kind: implement }
  rounds:
    kind: loop
    max: 2
    until: review
    steps:
      review: { kind: review }
  verify: { kind: gate, with: { gates: [quality-gate] } }
  align:
    kind: generic
    skill: pair-capability-align-pr
    return: { step: rounds, max: 2, on-max: fail }
${afterAlign}`)
  const run = { dir: runDir, files }
  await start(
    run,
    { file: join(main, workflowFile), text: source },
    {
      card,
      configuration: {
        text: `${configurationDefaults}host-command-timeout-seconds: 90\n${
          resolver === undefined ? '' : `steps: { resolve: { skill: ${resolver} } }\n`
        }`,
      },
    },
  )
  await next(run)
  await record(run, 'implement', { status: 'ok', summary: 'Implemented', pr, head, branch })
  await next(run)
  await record(run, 'rounds/review', {
    status: 'ok',
    summary: 'Approved',
    verdict: 'approved',
    reviewedHead: head,
    reportPath: '.pair/working/reviews/report.md',
    findings: [],
  })
  await next(run)
  await record(run, 'verify', { status: 'ok', summary: 'Verified', gatedHead: head })
  const lease = openSession(['resume', runId, '--engine', 'codex'])
  const file = join(runDir, 'align-result.txt')
  const offer = await nextSession(sessionProject(), run, lease[1], {})
  expect.soft(offer.ready[0]).toMatchObject({ id: 'align' })
  expect.soft(JSON.stringify(offer.ready[0])).toContain('refs/heads/main')
  return { run, lease, head, file }
}

it.each([false, true])('#752 F5: only accepts a published head (published=%s)', async published => {
  vi.mocked(runHostProcess).mockClear()
  const { run, lease, head, file } = await sessionAtAlignment()
  writeFileSync(
    file,
    fenced({
      status: 'ok',
      summary: 'Aligned',
      result: 'updated',
      handoff: JSON.stringify({
        status: 'updated',
        oldHead: head,
        newHead: mergeCommit,
        baseSha: head,
      }),
    }),
  )
  if (published)
    write(codeState, JSON.stringify({ head: mergeCommit, permission: 'write', merges: [] }))
  const outcome = await recordSession(sessionProject(), run, lease[1], { step: 'align', file })
  expect(outcome, JSON.stringify(outcome)).toMatchObject(
    published ? { status: 'ok' } : { status: 'failed', reason: 'invalid-result' },
  )
  // #924 R9 — both alignment reads keep the configured host limit.
  for (const action of ['pr-alignment', 'approval-target'])
    expect(
      vi.mocked(runHostProcess).mock.calls.find(([, args]) => args[1] === action)?.[3],
    ).toMatchObject({ timeout: 90_000 })
})

// #924 R7 AC1/2/5 — an installed skill with another name keeps the resolver's checks.
it.each([
  { skill: 'pair-capability-resolve-conflicts', override: undefined },
  { skill: 'pair-fixture-draft', override: 'pair-fixture-draft' },
])(
  '#924 AC2: session dispatches only the reported conflicts to $skill and rejects an unpublished resolution',
  async ({ skill, override }) => {
    const { run, lease, head, file } = await sessionAtAlignment(
      `  resolve:
    kind: generic
    skill: pair-capability-resolve-conflicts
    when: { output: align.result, is: [conflict] }
    return: { step: rounds, max: 2, on-max: escalate }
`,
      override,
    )
    // #924 R1 AC1/3 — the path list exceeds the prose limit as one JSON token.
    const paths = ['launch', 'record', 'review', 'settle'].map(
      name => `packages/workflows/src/engine/${name}.integration.test.ts`,
    )
    writeFileSync(
      file,
      fenced({
        status: 'failed',
        summary: 'Conflict',
        result: 'conflict',
        handoff: JSON.stringify({ status: 'conflict', paths }),
      }),
    )
    await recordSession(sessionProject(), run, lease[1], { step: 'align', file })
    const offer = await nextSession(sessionProject(), run, lease[1], {})
    expect(offer.ready[0]).toMatchObject({ id: 'resolve', uses: skill })
    expect(offer.ready[0]).toMatchObject({
      message: expect.not.stringContaining('Previous step handoff:'),
    })
    for (const fact of [head, `refs/heads/${branch}`, 'refs/heads/main', ...paths])
      expect(offer.ready[0]).toMatchObject({ message: expect.stringContaining(fact) })
    writeFileSync(
      file,
      fenced({
        status: 'ok',
        summary: 'Resolved',
        result: 'updated',
        handoff: JSON.stringify({
          status: 'updated',
          oldHead: head,
          newHead: mergeCommit,
          baseSha: head,
          paths,
        }),
      }),
    )
    const outcome = await recordSession(sessionProject(), run, lease[1], { step: 'resolve', file })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'invalid-result' })
  },
)

it('#752 F11: preflight failure does not consume an alignment dispatch', async () => {
  const head = installCodeHost('write')
  git('remote', 'add', 'origin', 'https://example.test/fixture/pair.git')
  git('worktree', 'add', '-b', branch, worktree, 'main')
  write('worktrees/42/.agents/skills/pair-capability-align-pr/SKILL.md', 'Align the pull request.')
  const source = namedWorkflow(`  implement: { kind: implement }
  rounds:
    kind: loop
    max: 2
    until: review
    steps:
      review: { kind: generic, skill: pair-fixture-draft }
  verify: { kind: gate, with: { gates: [quality-gate] } }
  align:
    kind: generic
    skill: pair-capability-align-pr
    return: { step: rounds, max: 2, on-max: fail }
`)
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: source }, { card })
  await next(run)
  await record(run, 'implement', { status: 'ok', summary: 'Implemented', pr, head, branch })
  await next(run)
  await record(run, 'rounds/review', drafted)
  await next(run)
  await record(run, 'verify', { status: 'ok', summary: 'Verified', gatedHead: head })
  const lease = openSession(['resume', runId, '--engine', 'codex'])
  write(codeState, JSON.stringify({ head: mergeCommit, permission: 'write', merges: [] }))
  const result = await nextSession(sessionProject(), run, lease[1], {})
  expect(result).toMatchObject({ ready: [], events: [{ step: 'align', state: 'failed' }] })
  const state = JSON.parse(readRun('state.json'))
  expect(state.returns?.align ?? 0).toBe(0)
  expect(state.steps.align).toMatchObject({ state: 'failed', reason: 'alignment-preflight' })
})

it('#696 AC-1/AC-4: replays review at the current PR head after a saved gate failure', async () => {
  const reviewedHead = git('rev-parse', 'HEAD').trim()
  write('.claude/skills/pair-process-review/SKILL.md', 'Review the PR.')
  const head = installCodeHost('write')
  git('worktree', 'add', '-b', branch, worktree, 'main')
  expect(git('-C', worktree, 'rev-parse', 'HEAD').trim()).toBe(head)
  expect(git('-C', worktree, 'status', '--porcelain')).toBe('')
  const source = namedWorkflow(`  implement: { kind: implement }
  review: { kind: review }
  verify:
    kind: gate
    with: { checks: [head-unchanged] }
    on-resume: { reason: head-changed, step: review }
`)
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: source }, { card })
  await next(run)
  await record(
    run,
    'implement',
    { status: 'ok', summary: 'Implemented', pr, head: reviewedHead, branch },
    { host: 'pair-run' },
  )
  await next(run)
  await record(run, 'review', {
    status: 'ok',
    summary: 'Approved',
    verdict: 'approved',
    reportPath: '.pair/working/reviews/report.md',
    reviewedHead,
    findings: [],
  })
  await next(run)
  await record(run, 'verify', { status: 'failed', summary: 'Head moved', reason: 'head-changed' })
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: {
      review: { state: 'ok', outputs: { reviewedHead } },
      verify: { state: 'failed', reason: 'head-changed' },
    },
  })

  const lease = openSession(['resume', runId, '--engine', 'codex'])

  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: {
      implement: {
        state: 'ok',
        executions: 1,
        host: 'pair-run',
        outputs: { pr, head: reviewedHead },
      },
      verify: { state: 'pending', executions: 1 },
    },
  })
  expect(advance(lease)).toMatchObject({
    run: 'running',
    ready: [{ id: 'review', attempt: 2, inputs: { pr, head }, worktree }],
  })
  successful(['stop', runId, ...lease])
})

const parkedApproval = {
  run: 'parked',
  ready: [],
  approval: { step: 'consent', question },
}

it('#696 AC-9: parks at an approval with the question for the session', () => {
  installCodeHost('write')
  const lease = startWorkflow(approvalStep)
  expect(advance(lease)).toMatchObject(parkedApproval)
  expect(JSON.parse(readRun('state.json'))).toMatchObject({
    steps: { consent: { state: 'needs-decision' } },
  })
})

it('#696 AC-9: a session answer from a read-only actor leaves approval parked', () => {
  installCodeHost('read')
  const lease = startWorkflow(approvalStep)
  advance(lease)

  expect(JSON.parse(successful(['next', runId, ...lease, '--answer', 'approve']))).toMatchObject(
    parkedApproval,
  )
  expect(JSON.parse(readRun('steps/consent/result.json'))).toMatchObject({
    status: 'needs-decision',
  })
})

it('#696 AC-9: a session answer from an authorized actor approves its exact PR head', () => {
  const head = installCodeHost('write')
  const lease = startWorkflow(approvalStep)
  advance(lease)

  expect(JSON.parse(successful(['next', runId, ...lease, '--answer', 'approve']))).toMatchObject({
    ready: [],
    events: [{ step: 'consent', state: 'ok', summary: expect.any(String) }],
  })
  expect(JSON.parse(readRun('steps/consent/result.json'))).toMatchObject({
    status: 'ok',
    approvedBy: approver,
    approvedPr: pr,
    approvedHead: head,
  })
  expect(advance(lease)).toMatchObject({ run: 'done', ready: [] })
})

it('#696 AC-9: an authorized session rejection stops the run and retains its note', async () => {
  installCodeHost('write')
  write(workflowFile, namedWorkflow(approvalStep))
  const lease = await openSessionForSetup({ workflow: 'quick', card, engine: 'codex' })
  const run = { dir: runDir, files }
  await nextSession(sessionProject(), run, lease[1], {})

  const note = 'Release notes omit the upgrade steps'
  expect(
    JSON.parse(successful(['next', runId, ...lease, '--answer', `reject:${note}`])),
  ).toMatchObject({ ready: [], events: [{ step: 'consent', state: 'failed' }] })
  expect(JSON.parse(readRun('steps/consent/result.json'))).toMatchObject({
    status: 'failed',
    reason: note,
  })
  expect(await nextSession(sessionProject(), run, lease[1], {})).toMatchObject({
    run: 'failed',
    ready: [],
  })
})

// The closure tests use real Git refs and a local bare transport. The fixture
// code-host adapter supplies the verified identity; no test contacts example.test.
function installClosureTransport(head: string) {
  const bare = join(main, '.pair/working/closure-remote.git')
  git('clone', '--bare', main, bare)
  git('remote', 'add', 'origin', 'https://example.test/fixture/pair.git')
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const shim = `${engineBin}/git`
  write(
    shim,
    `#!/bin/sh
case "$1 $2 $3 $4" in
  'ls-remote --exit-code --heads origin') exec '${realGit}' ls-remote --exit-code --heads '${bare}' "$5" ;;
  'fetch --no-tags origin '* ) exec '${realGit}' fetch --no-tags '${bare}' "$4" ;;
esac
case "$1" in fetch|ls-remote) exit 1 ;; esac
exec '${realGit}' "$@"
`,
  )
  chmodSync(join(main, shim), 0o755)
  write(codeState, JSON.stringify({ head, mergeCommit: head, permission: 'write', merges: [] }))
}

it.each([
  {
    name: 'merges the head covered by review, gate and approval',
    matches: true,
    state: 'ok',
    closure: false,
  },
  {
    name: 'refuses merge when the gate covered another head',
    matches: false,
    state: 'failed',
    closure: false,
  },
  {
    name: 'R754-03 finishes only verified post-merge closure',
    matches: true,
    state: 'ok',
    closure: true,
  },
  {
    name: '#931 AC3 merges the reviewed and gated head of a workflow with no approval step',
    matches: true,
    state: 'ok',
    closure: false,
    approval: false,
  },
  {
    name: '#931 AC3 refuses another gated head in a workflow with no approval step',
    matches: false,
    state: 'failed',
    closure: false,
    approval: false,
  },
  {
    name: '#931 AC3 finishes a verified closure in a workflow with no approval step',
    matches: true,
    state: 'ok',
    closure: true,
    approval: false,
  },
])('#696 AC-9: $name', async ({ matches, state, closure, approval = true }) => {
  const head = installCodeHost('write')
  installClosureTransport(head)
  const source = namedWorkflow(`  implement: { kind: implement }
  review: { kind: review }
  verify: { kind: gate, with: { checks: [head-unchanged] } }
${approval ? '  consent: { kind: approval }\n' : ''}  land: { kind: merge, with: { method: squash } }
`)
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: source }, { card })
  for (const [step, outputs] of Object.entries({
    implement: { pr, head, branch },
    review: {
      verdict: 'approved',
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: head,
      findings: [],
    },
    verify: { gatedHead: matches ? head : 'f'.repeat(40) },
    ...(approval && {
      consent: { approvedHead: head, approvedPr: pr, approvedBy: approver },
    }),
  })) {
    await next(run)
    expect(
      await record(run, step, { status: 'ok', summary: `Fixture ${step}`, ...outputs }),
    ).toMatchObject({
      status: 'ok',
    })
  }
  if (closure) {
    await next(run)
    write(
      codeState,
      JSON.stringify({ head, mergeCommit: head, permission: 'write', merges: [{ pr }] }),
    )
    write(`${backlog}/completed/${card}.md`, `# ${title}\n\n**Status**: Done\n`)
    rmSync(join(main, cardFile))
    const opened = JSON.parse(
      successful(['resume', runId, '--engine', 'codex', '--host', 'claude-workflow']),
    )
    expect(opened).toMatchObject({ status: 'complete' })
    expect(JSON.parse(readRun('state.json'))).toMatchObject({
      steps: { land: { host: 'claude-workflow' } },
    })
    expect(existsSync(worktree)).toBe(false)
    expect(JSON.parse(readRun('steps/land/result.json'))).toMatchObject({
      status: 'ok',
      merged: true,
    })
    expect(JSON.parse(readFileSync(join(main, codeState), 'utf8')).merges).toEqual([{ pr }])
    return
  }
  const lease = openSession(['resume', runId, '--engine', 'codex'])

  expect(advance(lease)).toMatchObject({
    ready: [],
    events: [{ step: 'land', state, summary: expect.any(String) }],
  })
  expect(JSON.parse(readFileSync(join(main, codeState), 'utf8'))).toMatchObject({
    merges: matches ? [expect.objectContaining({ pr, headSha: head, strategy: 'squash' })] : [],
  })
  expect(JSON.parse(readRun('steps/land/result.json'))).toMatchObject(
    matches
      ? { status: 'ok', merged: true, mergeCommit: head }
      : { status: 'failed', reason: 'head-moved' },
  )
  expect(existsSync(join(main, backlog, 'completed', `${card}.md`))).toBe(matches)
})

it('#931 AC3: refuses a merge when the declared approval recorded no approver', async () => {
  const head = installCodeHost('write')
  installClosureTransport(head)
  const run = { dir: runDir, files }
  const text = namedWorkflow(`  implement: { kind: implement }
  review: { kind: review }
  verify: { kind: gate, with: { checks: [head-unchanged] } }
  consent: { kind: approval, when: { has: [ask] } }
  land: { kind: merge }
`)
  await start(run, { file: join(main, workflowFile), text }, { card })
  const outputs = {
    implement: { pr, head, branch },
    review: {
      verdict: 'approved',
      reportPath: '.pair/working/reviews/report.md',
      reviewedHead: head,
      findings: [],
    },
    verify: { gatedHead: head },
  }
  for (const [step, output] of Object.entries(outputs)) {
    await next(run)
    await record(run, step, { status: 'ok', summary: `Fixture ${step}`, ...output })
  }
  advance(openSession(['resume', runId, '--engine', 'codex']))
  expect(JSON.parse(readRun('steps/land/result.json'))).toMatchObject({
    status: 'failed',
    reason: 'unverified-merge',
  })
  expect(JSON.parse(readFileSync(join(main, codeState), 'utf8')).merges).toEqual([])
})

it('R754-01 / AC-4: holds the card across workflows until the session stops', async () => {
  write('.pair/adoption/tech/workflows/other.yaml', workflow.replace('name: quick', 'name: other'))
  const startQuick = { workflow: 'quick', card, engine: 'codex' }
  const lockRequest = { workingArea: join(main, '.pair/working'), card }
  const terminalLock = acquireCardLock(lockRequest)
  if (terminalLock.kind !== 'acquired') throw new Error('fixture could not lock the card')
  await expect(openWorkflowSession(sessionProject(), startQuick)).rejects.toThrow('card-locked')
  terminalLock.lock.release()

  const lease = await openSessionForSetup(startQuick)
  expect(acquireCardLock(lockRequest)).toMatchObject({ kind: 'held', alive: true })
  const args = ['start', 'other', '--card', card, '--engine', 'codex']
  const refused = invoke(args)
  expect(refused.status).toBe(1)
  expect(refused.stderr).toContain('card-locked')
  expect(existsSync(join(main, '.pair/working/runs', `other-${card}`, 'state.json'))).toBe(false)
  await stopSession(main, { dir: runDir, files }, lease[1])
  expect(JSON.parse(successful(args))).toMatchObject({ runId: `other-${card}`, worktree })
})

it.each([
  { source: 'workflow', filter: 'has: [release]', label: 'release' },
  { source: 'configuration', filter: 'has: [release]', label: 'release' },
  { source: 'workflow', filter: 'status: [Draft]', label: undefined },
])(
  'R754-02: enforces the $source filter $filter before worktree setup',
  ({ source, filter, label }) => {
    const select = `select: { filter: { ${filter} } }\n`
    if (source === 'workflow') write(workflowFile, workflow + select)
    else {
      write(workflowFile, workflow + 'select: { filter: { has: [superseded] } }\n')
      write(configFile, configuration + select)
    }
    const args = ['start', 'quick', '--card', card, '--engine', 'codex', '--config', 'mine']
    const result = invoke(args)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('selection filter')
    expect(existsSync(worktree)).toBe(false)
    write(
      cardFile,
      `# ${title}\n\n${label === undefined ? '**Status**: Draft' : `**Status**: Ready\n**Labels**: ${label}`}\n`,
    )
    expect(JSON.parse(successful(args))).toMatchObject({ status: 'started', worktree })
  },
)

it.each(
  ['workflow', 'configuration'].flatMap(source =>
    [
      { filter: 'has: [release]', status: 'Draft', labels: '' },
      { filter: 'lacks: [paused]', status: 'Draft', labels: 'release, paused' },
    ].map(change => ({ source, ...change })),
  ),
)('R754-02 / AC-4: rejects resume outside the saved $source filter $filter', row => {
  const selection = `select: { filter: { ${row.filter} } }\n`
  const startArgs = ['start', 'quick', '--card', card, '--engine', 'codex', '--config', 'mine']
  write(cardFile, `# ${title}\n\n**Status**: Draft\n**Labels**: release\n`)
  write(workflowFile, workflow + (row.source === 'workflow' ? selection : ''))
  write(configFile, configuration + (row.source === 'configuration' ? selection : ''))
  const lease = openSession(startArgs)
  successful(['stop', runId, ...lease])
  git('worktree', 'remove', worktree)

  write(workflowFile, workflow)
  write(configFile, configuration)
  write(cardFile, `# ${title}\n\n**Status**: ${row.status}\n**Labels**: ${row.labels}\n`)
  const saved = readRun('state.json')
  for (const args of [['resume', runId, '--engine', 'codex'], startArgs]) {
    const result = invoke(args)
    expect(result.stderr).toContain('selection filter')
    expect(result.status).toBe(1)
    expect(readRun('state.json')).toBe(saved)
    expect(existsSync(worktree)).toBe(false)
    expect(existsSync(join(runDir, 'run.lock'))).toBe(false)
  }
})

it('R754-02 / AC-4: resumes pending refinement after the card meets the DoR on a Draft board', async () => {
  write(
    adoptionFile,
    `${filesystemPm}\n## State Mapping\n\n| Board State | Macrostate |\n| --- | --- |\n| Todo | Draft |\n| Done | Done |\n`,
  )
  const draft = `# ${title}\n\n**Status**: Todo\n`
  write(cardFile, draft)
  write('.claude/skills/pair-process-refine-story/SKILL.md', 'Refine a story.')
  const source =
    namedWorkflow('  refine: { kind: refine-story }\n') +
    'select: { filter: { status: [Draft] } }\n'
  write(workflowFile, source)
  commitFixture()
  const run = { dir: runDir, files }
  await start(run, { file: join(main, workflowFile), text: source }, { card })
  expect(await next(run)).toMatchObject({ ready: [{ id: 'refine' }] })

  write(
    cardFile,
    `${draft}
## Story Statement

As a maintainer
I want release notes
So that I can announce the release

## Task Breakdown

- [ ] Draft the notes

## Technical Analysis

Design: not required
`,
  )
  const lease = openSession(['resume', runId, '--engine', 'codex'])
  expect(advance(lease)).toMatchObject({ ready: [{ id: 'refine', attempt: 2 }] })
})

it('R754-03: refuses a closed card with unfinished agent work', async () => {
  await seedHeadlessRun()
  write(`${backlog}/completed/${card}.md`, `# ${title}\n\n**Status**: Done\n`)
  rmSync(join(main, cardFile))
  const saved = readRun('state.json')
  const result = invoke(['resume', runId, '--engine', 'codex'])
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('card-closed')
  expect(readRun('state.json')).toBe(saved)
})

it('R754-04: refuses the same undeclared alias during validate and start', () => {
  write(configFile, configuration + 'aliases: { undeclared: { effort: low } }\n')
  const flags = ['--engine', 'codex', '--config', 'mine']
  for (const args of [
    ['validate', 'quick', ...flags],
    ['start', 'quick', '--card', card, ...flags],
  ]) {
    const result = invoke(args)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/configuration-invalid:.*alias 'undeclared'/)
  }
  expect(existsSync(worktree)).toBe(false)
  expect(existsSync(join(runDir, 'configuration.yaml'))).toBe(false)
})

it('R754-05: renews the lease without replacing an outstanding step attempt', () => {
  const clock = '.pair/working/clock.cjs'
  write(clock, 'Date.now = () => Number(process.env.PAIR_TEST_NOW)\n')
  const now = Date.now()
  const setMinutes = (minutes: number) =>
    vi.stubEnv('PAIR_TEST_NOW', String(now + minutes * 60_000))
  vi.stubEnv('NODE_OPTIONS', `--require="${join(main, clock)}"`)
  try {
    setMinutes(0)
    const lease = openSession(['start', 'quick', '--card', card, '--engine', 'codex'])
    expect(advance(lease)).toMatchObject({ ready: [{ id: 'draft', attempt: 1 }] })
    setMinutes(50)
    expect(JSON.parse(successful(['renew', runId, ...lease]))).toMatchObject({ renewed: true })
    setMinutes(61)
    expect(
      JSON.parse(
        successful(['record', runId, 'draft', ...lease, '--result', '-'], fenced(drafted)),
      ),
    ).toMatchObject(drafted)
    expect(JSON.parse(readRun('state.json'))).toMatchObject({
      steps: { draft: { state: 'ok', executions: 1 } },
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

describe('R754-06: redirected cycle with explicit Codex skills', () => {
  beforeEach(() => {
    const target = 'team/skills'
    write(
      'pair.config.json',
      JSON.stringify({
        worktreeRoot: 'worktrees',
        asset_registries: {
          skills: { prefix: 'team', targets: [{ path: target, mode: 'canonical' }] },
        },
      }),
    )
    for (const skill of ['team-pair-fixture-draft', 'fixture-discuss'])
      write(
        `.agents/skills/${skill}/SKILL.md`,
        `---\nname: ${skill}\ndescription: Fixture skill\n---\n`,
      )
    write(
      workflowFile,
      workflow
        .replace('pair-fixture-draft', 'team-pair-fixture-draft')
        .replace('pair-fixture-discuss', 'fixture-discuss'),
    )
    cpSync(join(main, workflowRuntime), join(main, target, 'team-capability-workflow/scripts'), {
      recursive: true,
    })
    rmSync(join(main, '.claude/skills/pair-fixture-draft'), { recursive: true })
    for (const name of ['workflow-facts.mjs', 'worktree.mjs'])
      rmSync(join(main, workflowRuntime, name))
  })

  it('validates the workflow through the shipped CLI', () => {
    expect(JSON.parse(successful(['validate', 'quick', '--engine', 'codex']))).toMatchObject({
      workflow: 'quick',
    })
  })

  it('dispatches the exact skill through the shipped CLI', async () => {
    commitFixture()
    const lease = await openSessionForSetup({ workflow: 'quick', card, engine: 'codex' })
    expect(advance(lease)).toMatchObject({
      ready: [{ id: 'draft', uses: 'team-pair-fixture-draft' }],
    })
  })
})

it('R754-06: previews and invokes the configured implicit default', () => {
  write(
    'pair.config.json',
    JSON.stringify({
      worktreeRoot: 'worktrees',
      asset_registries: { skills: { prefix: 'team', target_path: 'team/skills' } },
    }),
  )
  const skill = 'team-process-refine-story'
  write(`team/skills/${skill}/SKILL.md`, 'Current skill.')
  write(
    workflowFile,
    namedWorkflow('  refine: { kind: refine-story, with: { mode: autonomous } }\n'),
  )
  commitFixture()
  expect(JSON.parse(successful(['validate', 'quick'])).steps).toMatchObject([{ skill }])
  const lease = openSession(['start', 'quick', '--card', card, '--engine', 'codex'])
  expect(advance(lease)).toMatchObject({
    ready: [
      { id: 'refine', uses: skill, message: expect.stringContaining(`Run the ${skill} skill.`) },
    ],
  })
})

it.each([
  { options: '{ mode: interactive }', interactive: true },
  { options: '{}', interactive: true },
  { options: '{ mode: autonomous }', interactive: false },
])('R754-07 / AC-2: routes refinement with $options', ({ options, interactive }) => {
  write('.claude/skills/pair-process-refine-story/SKILL.md', 'Refine a story.')
  commitFixture()
  const lease = startWorkflow(`  refine:
    kind: refine-story
    with: ${options}
`)
  const packet = advance(lease).ready[0]
  expect(packet).toMatchObject({ id: 'refine', interactive })
  expect(packet?.message.includes('Execution mode: unattended.')).toBe(!interactive)
})

it('#703 AC-2: resumes a headless parked brainstorm in the conversation', async () => {
  const text = `version: 1
name: quick
steps:
  discover: { kind: brainstorm }
`
  write(workflowFile, text)
  write('.claude/skills/pair-process-brainstorm/SKILL.md', 'Brainstorm.')
  commitFixture()
  const run = { dir: runDir, files }
  await start(run, { file: workflowFile, text }, { card })
  const launch = vi.fn()
  expect(
    await runSteps(
      {
        id: 'pair-run',
        files,
        style: 'instruction',
        isSafeText: () => true,
        launch,
        parkInteractive: {
          status: 'needs-decision',
          reason: 'interactive-step',
          summary: 'Needs conversation',
        },
      },
      runDir,
    ),
  ).toMatchObject({ run: 'parked' })
  expect(launch).not.toHaveBeenCalled()
  git('worktree', 'add', '-b', branch, worktree, 'main')
  const lease = openSession(['resume', runId, '--engine', 'codex'])
  const resumed = advance(lease) as { ready: Array<{ attempt: number }> }
  expect(resumed).toMatchObject({
    run: 'running',
    ready: [
      {
        id: 'discover',
        interactive: true,
        message: expect.stringContaining('pair-process-brainstorm'),
      },
    ],
  })
  successful(
    [
      'record',
      runId,
      'discover',
      ...lease,
      '--attempt',
      String(resumed.ready[0]?.attempt),
      '--result',
      '-',
    ],
    fenced({ status: 'ok', summary: 'No cards', cards: [] }),
  )
  expect(advance(lease)).toMatchObject({ run: 'done', ready: [] })
  successful(['stop', runId, ...lease])
})

it('#703 AC-4/6: a session skips fan-out after an empty brainstorm', async () => {
  const text = `version: 1
name: quick
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, skill: pair-fixture-draft, each: cards }
`
  write(workflowFile, text)
  const run = { dir: runDir, files }
  await start(run, { file: workflowFile, text }, { card })
  await next(run)
  await record(run, 'discover', { status: 'ok', summary: 'no cards', cards: [] })
  const lease = await openSessionForSetup({ runId, engine: 'codex' })
  expect(await nextSession(sessionProject(), run, lease[1], {})).toMatchObject({
    run: 'done',
    ready: [],
  })
  expect(JSON.parse(readRun('state.json')).steps.refine.state).toBe('skipped')
})

it.each([false, true])(
  '#703 AC-4: session reports completion only when Draft story children complete (complete=%s)',
  async complete => {
    const text = `version: 1
name: quick
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, skill: pair-fixture-draft, each: cards }
`
    write(workflowFile, text)
    for (const id of ['21', '22'])
      write(
        `${backlog}/not-started/${id}.md`,
        `# Story ${id}\n\n**Status**: Draft\n**Labels**: user story\n`,
      )
    write(
      `${engineBin}/pair-cli`,
      `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
fs.writeFileSync('.pair/working/fanout-args.json', JSON.stringify(process.argv.slice(2)))
if (${complete}) for (const id of ['21', '22']) {
  const file = path.join('.pair/working/runs', 'quick-' + id, 'state.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.steps.refine.state = 'ok'
  fs.writeFileSync(file, JSON.stringify(state))
}
`,
    )
    chmodSync(join(main, engineBin, 'pair-cli'), 0o755)
    const run = { dir: runDir, files }
    await start(run, { file: workflowFile, text }, { card })
    await next(run)
    await record(run, 'discover', { status: 'ok', summary: 'cards', cards: ['21', '22'] })
    const lease = await openSessionForSetup({ runId, engine: 'codex' })
    await nextSession(sessionProject(), run, lease[1], {})
    expect(JSON.parse(readFileSync(join(main, '.pair/working/fanout-args.json'), 'utf8'))).toEqual([
      'run',
      'quick',
      '--card',
      '21,22',
      '--filter',
      'user story',
      '--status',
      'Draft',
    ])
    for (const id of ['21', '22']) {
      const child = JSON.parse(
        readFileSync(join(main, '.pair/working/runs', `quick-${id}`, 'state.json'), 'utf8'),
      )
      expect(child.steps.refine.state).toBe(complete ? 'ok' : 'pending')
    }
    expect(JSON.parse(readRun('state.json')).steps.refine.state === 'ok').toBe(complete)
  },
)
