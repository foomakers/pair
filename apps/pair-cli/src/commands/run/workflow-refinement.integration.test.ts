import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'stream'
import { fileSystemService as fs } from '@pair/content-ops'
import { next, record, start } from '@pair/workflows'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import type { SpawnIterationInput } from './spawn'
import { readWorkflowCards } from './workflow-selection'
import type { WorkflowHostDependencies } from './workflow-host'

/**
 * #678 batch and refinement behavior through the command entry point and a temporary project.
 */

const HEAD = 'a'.repeat(40)
const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
const IMPLEMENTED = fenced({
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
})
const REVIEWED = fenced({
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reviewedHead: HEAD,
  reportPath: '.pair/working/reviews/12/report.md',
  findings: [],
})
const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    gates: [quality-gate]
  review:
    kind: review
`
const REGISTRY = `### Custom Gate Registry

| Order | Key | Gate | Command |
| --- | --- | --- | --- |
| 1 | quality-gate | Quality Gate | \`true\` |
`

/** A fake skill answers with the agent's final message, `undefined` when the agent dies, or throws on a crash. */
type FakeSkill = () => string | undefined
type Launched = Pick<SpawnIterationInput, 'promptText' | 'cwd' | 'autonomyArgs'>

let project: string
let lines: string[]
let launched: Launched[]

const write = (path: string, content: string) => {
  fs.mkdirSync(join(project, path, '..'), { recursive: true })
  fs.writeFileSync(join(project, path), content)
}
const runDir = (id = 'quick-627') => join(project, '.pair/working/runs', id)
const states = (id?: string) =>
  Object.fromEntries(
    Object.entries(
      (
        JSON.parse(fs.readFileSync(join(runDir(id), 'state.json'))) as {
          steps: Record<string, { state: string }>
        }
      ).steps,
    ).map(([step, record]) => [step, record.state]),
  )

/** The skill a prompt invokes: `/<skill>` on a slash engine, `Run the <skill> skill.` on an instruction one. */
const skillOf = (prompt: string) => /^(?:\/|Run the )(\S+)/.exec(prompt)?.[1] ?? ''

function deps(skills: Record<string, FakeSkill>, over: Partial<WorkflowHostDependencies> = {}) {
  const workflow: WorkflowHostDependencies = {
    runIteration: async input => {
      launched.push({
        promptText: input.promptText,
        cwd: input.cwd,
        autonomyArgs: input.autonomyArgs,
      })
      const skill = skillOf(input.promptText)
      const classify = () => fenced({ status: 'ok', summary: 'Classified', tier: 'green' })
      const text = (skills[skill] ??
        (skill === 'pair-capability-classify' ? classify : undefined))!()
      if (text !== undefined) input.onEvent?.({ type: 'result', subtype: 'success', result: text })
      return text === undefined
        ? { outcome: 'failed', detail: 'timed out (idle): no engine event for 1800s' }
        : { outcome: 'success', detail: 'terminal event: success' }
    },
    readCard: async () => ({ title: 'A card' }),
    readResultFacts: async () => ({ head: HEAD }),
    prepareWorktree: async ({ main, card }) => {
      const dir = join(main, 'worktrees', card)
      const skills = join(dir, '.claude/skills')
      if (!fs.existsSync(skills)) {
        fs.mkdirSync(join(dir, '.claude'), { recursive: true })
        fs.symlinkSync(join(main, '.claude/skills'), skills)
      }
      return dir
    },
    engineAvailable: () => true,
    ...over,
  }
  return { workflow }
}

const OK = { 'pair-process-implement': () => IMPLEMENTED, 'pair-process-review': () => REVIEWED }

const run = (
  args: string[],
  skills: Record<string, FakeSkill> = OK,
  options: Record<string, unknown> = {},
  over: Partial<WorkflowHostDependencies> = {},
) =>
  handleRunCommand(
    parseRunCommand({ card: '627', cwd: project, ...options }, args),
    fs,
    deps(skills, over),
  )

beforeEach(() => {
  project = fs.mkdtempSync(join(tmpdir(), 'pair-workflow-'))
  lines = []
  launched = []
  for (const skill of [
    'pair-process-implement',
    'pair-process-review',
    'pair-process-fix',
    'pair-capability-classify',
    'my-skill',
  ])
    write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
  write('.pair/adoption/tech/way-of-working.md', REGISTRY)
  write('.pair/adoption/tech/workflows/quick.yaml', QUICK)
  const keep = (...args: unknown[]) => void lines.push(args.join(' '))
  vi.spyOn(console, 'log').mockImplementation(keep)
  vi.spyOn(console, 'error').mockImplementation(keep)
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(project, { recursive: true, force: true })
})

describe('#701 F-01 delivery selection', () => {
  it('selects Ready cards only for fresh delivery', () => {
    const delivery = fs.readFileSync(
      join(__dirname, '../../../../../.pair/adoption/tech/workflows/delivery.yaml'),
    )
    expect(delivery).toMatch(/select:\s*\n\s*filter:\s*\{\s*status:\s*\[Ready\]/)
  })
})

it('F-25 keeps batch membership inside a project with selection in its path', async () => {
  const renamed = `${project}-selection-service`
  await fs.rename(project, renamed)
  project = renamed
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: [
      {
        id: '9',
        title: '9',
        body: '',
        labels: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: false,
        prerequisites: [],
      },
    ],
    readDependencies: async ids => ids.map(id => ({ id, prerequisites: [] })),
    readMerged: async () => [],
    readClosed: async () => [],
  })
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1' }, ['quick']),
    fs,
    deps(OK, { readSelection }),
  )
  const dirs = fs.readdirSync(join(project, '.pair/working/runs'))
  expect(
    dirs.some(dir => dir.name.startsWith('quick-membership-')),
    lines.join('\n'),
  ).toBe(true)
})

describe('#701 F-02 retained batch membership', () => {
  it('F-12 does not launch an unstarted member moved to Draft', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
    )
    let resumed = false
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: ['9', '10'].map(id => ({
        id,
        title: id,
        body: '',
        labels: [],
        assignees: [],
        status: resumed && id === '10' ? 'Draft' : 'Ready',
        boardState: resumed && id === '10' ? 'Draft' : 'Ready',
        closed: resumed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    const command = parseRunCommand({ cwd: project, verbose: true, root: '1' }, ['quick'])
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    resumed = true
    launched = []
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    expect(launched).toHaveLength(0)
    expect(lines.join('\n')).toContain('#10: not-applicable')
  })

  it('F-14 keeps a closed unmerged batch prerequisite blocking its dependent on restart', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
    )
    let closed = false
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: ['9', '10'].map(id => ({
        id,
        title: id,
        body: '',
        labels: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    const command = parseRunCommand({ cwd: project, verbose: true, root: '1' }, ['quick'])
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    closed = true
    lines = []
    launched = []
    const restart = parseRunCommand({ cwd: project, verbose: true, root: '1', restart: true }, [
      'quick',
    ])
    await handleRunCommand(restart, fs, deps(parked, { readSelection }))
    expect(launched).toHaveLength(0)
    expect(lines.join('\n')).toContain('#10: waiting')
  })

  it.each([
    ['NOT_PLANNED', false],
    ['COMPLETED', true],
  ])('F-14 retains interrupted closed member %s restart=%s', async (reason, restart) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
    )
    let closed = false
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: ['9', '10'].map(id => ({
        id,
        title: id,
        body: '',
        labels: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        stateReason: closed && id === '9' ? reason : null,
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    const command = parseRunCommand({ cwd: project, verbose: true, root: '1' }, ['quick'])
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    const runs = join(project, '.pair/working/runs')
    for (const dir of fs.readdirSync(runs)) {
      if (dir.name.startsWith('quick-selection-'))
        fs.rmSync(join(runs, dir.name, 'summary.json'), { force: true })
    }
    closed = true
    launched = []
    await handleRunCommand(
      parseRunCommand({ cwd: project, verbose: true, root: '1', restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )(
    'F-14 retains legacy tier-scoped membership after interruption: %o',
    async ({ scope, restart }) => {
      write(
        'pair.config.json',
        JSON.stringify({ workflows: { quick: { tiers: { 'risk:red': 'red' } } } }),
      )
      write(
        '.pair/adoption/tech/configurations/red.yaml',
        'version: 1\nname: red\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready] } }\n',
      )
      let closed = false
      const readMerged = vi.fn(async () => [] as string[])
      const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
        cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
          id,
          title: id,
          body: '',
          labels: closed && id === '9' ? ['auto', 'risk:yellow'] : ['auto', 'risk:red'],
          status: 'Ready',
          boardState: 'Ready',
          closed: closed && id === '9',
          prerequisites: id === '10' ? ['9'] : [],
        })),
        readDependencies: async ids =>
          ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
        readMerged,
        readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      })
      const parked = {
        'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
      }
      const command = parseRunCommand({ cwd: project, verbose: true, ...scope }, ['quick'])
      await handleRunCommand(command, fs, deps(parked, { readSelection }))
      expect(
        launched.some(item => item.promptText.includes('- card: 9')),
        lines.join('\n'),
      ).toBe(true)
      const runs = join(project, '.pair/working/runs')
      for (const dir of fs.readdirSync(runs))
        if (dir.name.startsWith('quick-selection-')) {
          const summary = join(runs, dir.name, 'summary.json')
          if (fs.existsSync(summary))
            fs.rmSync(join(runs, dir.name, 'members', 'card-9'), { force: true, recursive: true })
          fs.rmSync(summary, { force: true })
        }
      closed = true
      launched = []
      await handleRunCommand(
        parseRunCommand({ cwd: project, verbose: true, ...scope, restart }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      expect(readMerged).toHaveBeenCalledWith(['9'])
      expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
    },
  )

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )('F-14 retains membership when selectors change: %o', async ({ scope, restart }) => {
    const workflow = (status: string) =>
      QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
    const tier = (status: string) =>
      `version: 1\nname: red\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [${status}] } }\n`
    write(
      'pair.config.json',
      JSON.stringify({ workflows: { quick: { tiers: { 'risk:red': 'red' } } } }),
    )
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
    write('.pair/adoption/tech/configurations/red.yaml', tier('Ready'))
    let closed = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto', 'risk:red'],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, verbose: true, ...scope }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    const runs = join(project, '.pair/working/runs')
    for (const dir of fs.readdirSync(runs))
      if (dir.name.startsWith('quick-selection-'))
        fs.rmSync(join(runs, dir.name, 'summary.json'), { force: true })
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Review'))
    write('.pair/adoption/tech/configurations/red.yaml', tier('Ready, Review'))
    closed = true
    launched = []
    await handleRunCommand(
      parseRunCommand({ cwd: project, verbose: true, ...scope, restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(readMerged).toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  function interruptLegacyBatch(inherited: boolean) {
    for (const dir of fs.readdirSync(join(project, '.pair/working/runs')))
      if (dir.name.startsWith('quick-selection-')) {
        const directory = join(project, '.pair/working/runs', dir.name)
        const summary = join(directory, 'summary.json')
        if (!inherited && fs.existsSync(summary))
          fs.rmSync(join(directory, 'members', 'card-9'), { force: true, recursive: true })
        fs.rmSync(summary, { force: true })
      }
    // Simulate a batch interrupted before stable membership was introduced.
    for (const dir of fs.readdirSync(join(project, '.pair/working/runs')))
      if (dir.name.startsWith('quick-membership-'))
        fs.rmSync(join(project, '.pair/working/runs', dir.name), { recursive: true, force: true })
  }

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].flatMap(restart =>
        [false, true].map(inherited => ({ scope, restart, inherited })),
      ),
    ),
  )(
    'F-14 retains membership after per-card reconfiguration: %o',
    async ({ scope, restart, inherited }) => {
      const workflow = (status: string) =>
        QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
      write(
        'pair.config.json',
        JSON.stringify({ workflows: { quick: { tiers: { 'risk:red': 'red' } } } }),
      )
      write(
        '.pair/adoption/tech/configurations/red.yaml',
        `version: 1\nname: red\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\n${inherited ? '' : 'select: { filter: { status: [Ready, Review] } }\n'}`,
      )
      write(
        '.pair/adoption/tech/configurations/yellow.yaml',
        'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
      )
      let closed = false
      const readMerged = vi.fn(async () => [] as string[])
      const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
        cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
          id,
          title: id,
          body: '',
          labels: ['auto', 'risk:red'],
          status: 'Ready',
          boardState: 'Ready',
          closed: closed && id === '9',
          prerequisites: id === '10' ? ['9'] : [],
        })),
        readDependencies: async ids =>
          ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
        readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
        readMerged,
      })
      const parked = {
        'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
      }
      await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      interruptLegacyBatch(inherited)
      if (inherited) write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, [
          'quick',
        ]),
        fs,
        deps(parked, { readSelection }),
      )
      expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
      if (restart || inherited)
        await handleRunCommand(
          parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
          fs,
          deps(parked, { readSelection }),
        )
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      closed = true
      launched = []
      readMerged.mockClear()
      await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope, restart: inherited ? restart : true }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      expect(readMerged).toHaveBeenCalledWith(['9'])
      expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
    },
  )

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )(
    'F-14 retains archived membership without original configuration: %o',
    async ({ scope, restart }) => {
      const workflow = (status: string) =>
        QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
      write(
        '.pair/adoption/tech/configurations/yellow.yaml',
        'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
      )
      let closed = false
      const readMerged = vi.fn(async () => [] as string[])
      const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
        cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
          id,
          title: id,
          body: '',
          labels: ['auto', 'risk:red'],
          status: 'Ready',
          boardState: 'Ready',
          closed: closed && id === '9',
          prerequisites: id === '10' ? ['9'] : [],
        })),
        readDependencies: async ids =>
          ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
        readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
        readMerged,
      })
      const parked = {
        'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
      }
      await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      interruptLegacyBatch(true)
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, [
          'quick',
        ]),
        fs,
        deps(parked, { readSelection }),
      )
      expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      closed = true
      launched = []
      readMerged.mockClear()
      await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      expect(readMerged).toHaveBeenCalledWith(['9'])
      expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
    },
  )

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )('F-29 ignores malformed archived state: %o', async ({ scope, restart }) => {
    const workflow = (status: string) =>
      QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
    write(
      '.pair/adoption/tech/configurations/yellow.yaml',
      'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
    )
    let closed = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto', 'risk:red'],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    interruptLegacyBatch(true)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    fs.writeFileSync(join(runDir('quick-9'), 'state.json'), '{')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    closed = true
    launched = []
    readMerged.mockClear()
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(readMerged).toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )('F-14 recovers selector with corrupt archived state: %o', async ({ scope, restart }) => {
    const workflow = (status: string) =>
      QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
    write(
      '.pair/adoption/tech/configurations/yellow.yaml',
      'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
    )
    let closed = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto', 'risk:red'],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    interruptLegacyBatch(true)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
    fs.writeFileSync(join(runDir('quick-9'), 'state.json'), '{')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    closed = true
    launched = []
    readMerged.mockClear()
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(readMerged).toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )('F-29 ignores corrupt archived configuration: %o', async ({ scope, restart }) => {
    const workflow = (status: string) =>
      QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
    write(
      '.pair/adoption/tech/configurations/yellow.yaml',
      'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
    )
    let closed = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto', 'risk:red'],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    interruptLegacyBatch(true)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    fs.writeFileSync(join(runDir('quick-9'), 'configuration.yaml'), '[')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    closed = true
    launched = []
    readMerged.mockClear()
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(readMerged).toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )('review probe F-29 skips unreadable archived workflow: %o', async ({ scope, restart }) => {
    const workflow = (status: string) =>
      QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
    write(
      '.pair/adoption/tech/configurations/yellow.yaml',
      'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
    )
    let closed = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed && 'filter' in scope ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto', 'risk:red'],
        status: 'Ready',
        boardState: 'Ready',
        closed: closed && id === '9',
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    interruptLegacyBatch(true)
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    const unavailable = join(runDir('quick-9'), 'workflow.yaml')
    fs.chmodSync(unavailable, 0o000)
    expect(() => fs.readFileSync(unavailable)).toThrow(/EACCES/)
    await handleRunCommand(
      parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(states('quick-9')['implement']).toBe('blocked')
    const archives = join(runDir('quick-9'), 'archive')
    const unreadable = fs
      .readdirSync(archives)
      .map(entry => join(archives, entry.name, 'workflow.yaml'))
      .filter(path => (fs.statSync(path).mode & 0o777) === 0)
    expect(unreadable).toHaveLength(1)
    expect(() => fs.readFileSync(unreadable[0]!)).toThrow(/EACCES/)
    expect(fs.readFileSync(unavailable)).toContain('name: quick')
    write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
    closed = true
    launched = []
    readMerged.mockClear()
    const exit = await handleRunCommand(
      parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(exit, lines.join('\n')).toBe(0)
    expect(readMerged).toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it.each(
    [{ root: '1' }, { filter: 'auto' }].flatMap(scope =>
      [false, true].map(restart => ({ scope, restart })),
    ),
  )(
    'review probe F-29 skips unreadable archived workflow for a still-open card: %o',
    async ({ scope, restart }) => {
      const workflow = (status: string) =>
        QUICK.replace('name: quick', `name: quick\nselect: { filter: { status: [${status}] } }`)
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready'))
      write(
        '.pair/adoption/tech/configurations/yellow.yaml',
        'version: 1\nname: yellow\ndefaults: { engine: claude, model: claude-sonnet-5-5, effort: medium }\nselect: { filter: { status: [Ready, Draft] } }\n',
      )
      const readMerged = vi.fn(async () => [] as string[])
      const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
        cards: ['9', '10'].map(id => ({
          id,
          title: id,
          body: '',
          labels: ['auto', 'risk:red'],
          status: 'Ready',
          boardState: 'Ready',
          closed: false,
          prerequisites: id === '10' ? ['9'] : [],
        })),
        readDependencies: async ids =>
          ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
        readClosed: async () => [],
        readMerged,
      })
      const parked = {
        'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
      }
      await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, [
          'quick',
        ]),
        fs,
        deps(parked, { readSelection }),
      )
      expect(fs.readFileSync(join(runDir('quick-9'), 'configuration.yaml'))).toContain('Draft')
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      const unavailable = join(runDir('quick-9'), 'workflow.yaml')
      fs.chmodSync(unavailable, 0o000)
      expect(() => fs.readFileSync(unavailable)).toThrow(/EACCES/)
      await handleRunCommand(
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      expect(states('quick-9')['implement']).toBe('blocked')
      const archives = join(runDir('quick-9'), 'archive')
      const unreadable = fs
        .readdirSync(archives)
        .map(entry => join(archives, entry.name, 'workflow.yaml'))
        .filter(path => (fs.statSync(path).mode & 0o777) === 0)
      expect(unreadable).toHaveLength(1)
      expect(() => fs.readFileSync(unreadable[0]!)).toThrow(/EACCES/)
      expect(fs.readFileSync(unavailable)).toContain('name: quick')
      write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
      launched = []
      readMerged.mockClear()
      const exit = await handleRunCommand(
        parseRunCommand({ cwd: project, ...scope, restart }, ['quick']),
        fs,
        deps(parked, { readSelection }),
      )
      expect(exit, lines.join('\n')).toBe(0)
      expect(readMerged).not.toHaveBeenCalledWith(['9'])
      expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
    },
  )

  it('F-27 isolates legacy membership between label selections', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
    )
    let fresh = false
    const readMerged = vi.fn(async () => [] as string[])
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (fresh ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: [fresh ? 'other' : 'with space'],
        status: 'Ready',
        boardState: 'Ready',
        closed: false,
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
      readClosed: async ids => (fresh ? ids.filter(id => id === '9') : []),
      readMerged,
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    await handleRunCommand(
      parseRunCommand({ cwd: project, filter: 'with space' }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    const runs = join(project, '.pair/working/runs')
    for (const dir of fs.readdirSync(runs)) {
      if (dir.name.startsWith('quick-membership-'))
        fs.rmSync(join(runs, dir.name), { recursive: true, force: true })
      if (dir.name.startsWith('quick-selection-'))
        fs.rmSync(join(runs, dir.name, 'summary.json'), { force: true })
    }
    fresh = true
    launched = []
    readMerged.mockClear()
    await handleRunCommand(
      parseRunCommand({ cwd: project, filter: 'other' }, ['quick']),
      fs,
      deps(parked, { readSelection }),
    )
    expect(readMerged).not.toHaveBeenCalledWith(['9'])
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(true)
  })

  it('F-14 retains a filtered-out closed prerequisite without a merge', async () => {
    let closed = false
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      cards: (closed ? ['10'] : ['9', '10']).map(id => ({
        id,
        title: id,
        body: '',
        labels: ['auto'],
        status: 'Ready',
        boardState: 'Ready',
        closed: false,
        prerequisites: id === '10' ? ['9'] : [],
      })),
      readClosed: async ids => (closed ? ids.filter(id => id === '9') : []),
      readMerged: async () => [],
      readDependencies: async ids =>
        ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    const command = parseRunCommand({ cwd: project, verbose: true, filter: 'auto' }, ['quick'])
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    closed = true
    launched = []
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(false)
  })

  it('F-15 releases a dependent when a parked prerequisite is completed', async () => {
    let merged = false
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
      readMerged: async ids => (merged ? [...ids] : []),
      cards: ['9', '10'].map(id => ({
        id,
        title: id,
        body: '',
        labels: [],
        boardState: 'Ready',
        status: 'Ready',
        closed: merged && id === '9',
        stateReason: merged && id === '9' ? 'COMPLETED' : null,
        prerequisites: id === '10' ? ['9'] : [],
      })),
    })
    const parked = {
      'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
    }
    const command = parseRunCommand({ cwd: project, verbose: true, root: '1' }, ['quick'])
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    merged = true
    launched = []
    lines = []
    await handleRunCommand(command, fs, deps(parked, { readSelection }))
    expect(launched.some(item => item.promptText.includes('- card: 10'))).toBe(true)
    expect(lines.join('\n')).not.toContain('#10: waiting')
  })

  it.each([false, true])(
    'F-14 keeps a parked Review prerequisite blocking on restart=%s',
    async restart => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
      )
      let status = 'Ready'
      const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
        cards: ['9', '10'].map(id => ({
          id,
          title: id,
          body: '',
          labels: [],
          assignees: [],
          status: id === '9' ? status : 'Ready',
          boardState: id === '9' ? status : 'Ready',
          closed: false,
          prerequisites: id === '10' ? ['9'] : [],
        })),
      })
      const parked = {
        'pair-process-implement': () => fenced({ status: 'blocked', summary: 'waiting' }),
      }
      const command = parseRunCommand({ cwd: project, verbose: true, root: '1' }, ['quick'])
      await handleRunCommand(command, fs, deps(parked, { readSelection }))
      status = 'Review'
      lines = []
      launched = []
      const retry = parseRunCommand({ cwd: project, verbose: true, root: '1', restart }, ['quick'])
      await handleRunCommand(retry, fs, deps(parked, { readSelection }))
      expect(lines.join('\n')).toContain('#10: waiting')
      expect(lines.join('\n')).toContain('without --restart')
      expect(launched.every(item => !item.promptText.includes('- card: 10'))).toBe(true)
    },
  )
})

describe('#701 AC-3 default workflow', () => {
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: [
      {
        id: '627',
        title: 'Story',
        body: '',
        labels: [],
        assignees: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: false,
        prerequisites: [],
      },
    ],
  })
  it('uses the configured default ahead of the first matching mapped workflow', async () => {
    write(
      'pair.config.json',
      JSON.stringify({ defaultWorkflow: 'quick', workflows: { other: {}, quick: {} } }),
    )
    write('.pair/adoption/tech/workflows/other.yaml', QUICK.replace('name: quick', 'name: other'))
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('F-03 routes an unnamed scoped run to the default workflow', async () => {
    write('pair.config.json', JSON.stringify({ defaultWorkflow: 'quick' }))
    const command = parseRunCommand({ cwd: project, root: '100', dryRun: true }, [])
    expect(await handleRunCommand(command, fs, deps(OK, { readSelection }))).toBe(0)
    expect(lines.join('\n')).toContain('Dry run: 627')
  })

  it('F-11 forwards and validates parallelism for the default workflow', async () => {
    write('pair.config.json', JSON.stringify({ defaultWorkflow: 'quick' }))
    const command = parseRunCommand({ cwd: project, root: '100', parallel: '3', dryRun: true }, [])
    expect(await handleRunCommand(command, fs, deps(OK, { readSelection }))).toBe(0)
    expect(lines.join('\n')).toContain('parallel 3')
    expect(() => parseRunCommand({ root: '100', parallel: '0' }, [])).toThrow(/parallel/)
  })

  it('F-03 lists workflows for an unnamed run without a default', async () => {
    write('pair.config.json', '{}')
    const command = parseRunCommand({ cwd: project }, [])
    expect(await handleRunCommand(command, fs, deps(OK))).toBe(0)
    expect(lines.join('\n')).toContain('Available workflows:')
  })

  it('F-23 identifies missing gate targets in workflow listings', async () => {
    write('pair.config.json', '{}')
    write(
      '.pair/adoption/tech/workflows/delivery.yaml',
      QUICK.replace('name: quick', 'name: delivery').replace('quality-gate', 'target:pr'),
    )
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(lines.join('\n')).toMatch(/pair run delivery --card 627.*unknown gate target 'pr'/)
  })

  it('F-21 lists the shipped Quick fallback without adopted workflows', async () => {
    write('pair.config.json', '{}')
    fs.rmSync(join(project, '.pair/adoption/tech/workflows'), { recursive: true, force: true })
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(lines.join('\n')).toContain('pair run quick --card 627')
  })

  it('F-04 applies explicit filters to the default card', async () => {
    write('pair.config.json', JSON.stringify({ defaultWorkflow: 'quick' }))
    expect(await run([], OK, { filter: 'unrelated' }, { readSelection })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(lines.join('\n')).toContain('selection filter')
  })

  it('refuses an unknown default before launching', async () => {
    write(
      'pair.config.json',
      JSON.stringify({ defaultWorkflow: 'missing', workflows: { quick: {} } }),
    )
    await expect(run([], OK, {}, { readSelection })).rejects.toThrow(/missing/)
    expect(launched).toHaveLength(0)
  })

  it('lists available workflows and exits successfully when none accepts the card', async () => {
    write('pair.config.json', JSON.stringify({ workflows: { quick: {} } }))
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Draft] } }'),
    )
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(lines.join('\n').split('Available workflows')[1]).toMatch(/pair run quick/)
  })

  it('lists available workflows even when no workflow is mapped', async () => {
    write('pair.config.json', JSON.stringify({}))
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(lines.join('\n').split('Available workflows')[1]).toMatch(/pair run quick/)
  })

  it('lists all available workflows, including unmapped ones, one per launch line', async () => {
    write('pair.config.json', JSON.stringify({ workflows: { quick: {} } }))
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Draft] } }'),
    )
    write('.pair/adoption/tech/workflows/other.yaml', QUICK.replace('name: quick', 'name: other'))
    expect(await run([], OK, {}, { readSelection })).toBe(0)
    expect(launched).toHaveLength(0)
    const listing = lines.join('\n').split('Available workflows')[1]
    expect(listing).toContain('pair run quick --card 627')
    expect(listing).toContain('pair run other --card 627')
  })
})

describe('#701 AC-4 no-selection confirmation', () => {
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: [
      {
        id: '627',
        title: 'Ready story',
        body: '',
        labels: [],
        assignees: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: false,
        prerequisites: [],
      },
      {
        id: '628',
        title: 'Draft story',
        body: '',
        labels: [],
        assignees: [],
        status: 'Draft',
        boardState: 'Draft',
        closed: false,
        prerequisites: [],
      },
      {
        id: '629',
        title: 'Closed story',
        body: '',
        labels: [],
        assignees: [],
        status: 'Ready',
        boardState: 'Ready',
        closed: true,
        prerequisites: [],
      },
    ],
  })

  it.each([
    ['named', 'confirmed', 'y\n', true],
    ['named', 'declined', 'n\n', false],
    ['named', 'no terminal', undefined, false],
    ['default', 'confirmed', 'y\n', true],
    ['default', 'declined', 'n\n', false],
    ['default', 'no terminal', undefined, false],
  ] as const)(
    '%s workflow, %s: previews eligible cards before any launch',
    async (route, _case, answer, shouldLaunch) => {
      if (route === 'default')
        write('pair.config.json', JSON.stringify({ defaultWorkflow: 'quick' }))
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
      )
      const input = Object.assign(new PassThrough(), { isTTY: answer !== undefined })
      if (answer !== undefined) input.end(answer)
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
      const observed: string[] = []
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) =>
        observed.push(args.join(' ')),
      )
      const runIteration: NonNullable<WorkflowHostDependencies['runIteration']> = async value => {
        expect(observed.join('\n')).toContain('627')
        launched.push(value)
        value.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: OK[skillOf(value.promptText) as keyof typeof OK](),
        })
        return { outcome: 'success', detail: 'terminal event: success' }
      }
      expect(
        await handleRunCommand(
          parseRunCommand({ cwd: project }, route === 'default' ? [] : ['quick']),
          fs,
          deps(OK, { readSelection, runIteration }),
        ),
      ).toBe(0)
      const preview = observed.join('\n')
      expect(preview).toContain('627')
      expect(preview).not.toContain('628')
      expect(preview).not.toContain('629')
      if (answer === undefined) expect(preview).toMatch(/--card|--root|--filter/)
      expect(launched.length > 0).toBe(shouldLaunch)
    },
  )
})

describe('shipped refinement (#678 AC-1, AC-5, AC-6 and AC-9)', () => {
  it.each([
    ['successful transitions', undefined, false, undefined],
    ['a refused Ready write (R744-01)', 'refused', false, undefined],
    ['an applied Ready write with no confirmation (R744-01)', 'unconfirmed', false, undefined],
    ['an unconfirmed Ready write saved by an older version (R744-01)', 'legacy', false, undefined],
    ['canonical board states (R744-01)', undefined, true, undefined],
    ['a stale task count after a refused write (R744-11)', 'refused', false, 'tasks'],
    ['a stale task count after Ready lands (R744-11)', 'unconfirmed', false, 'tasks'],
    ['stale refinement after Ready lands (R744-07)', 'unconfirmed', false, 'Assumptions'],
    ['a missing batch summary (R744-24, AC-4/AC-6)', 'summary', false, undefined],
  ] as const)('completes and skips cards with %s', async (_name, failure, canonical, stale) => {
    const source = '.pair/adoption/tech/workflows/refinement.yaml'
    write(
      source,
      fs.readFileSync(join(__dirname, '../../../../../packages/knowledge-hub/dataset', source)),
    )
    if (!canonical)
      write(
        '.pair/adoption/tech/way-of-working.md',
        '## State Mapping\n\n| Board State | Macrostate |\n| --- | --- |\n| Todo | Draft |\n| Refined | Ready |\n',
      )
    for (const skill of ['pair-process-refine-story', 'pair-process-plan-tasks'])
      write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
    const ids = ['9', '10', '12']
    const [draft, ready]: [string, string] = canonical ? ['Draft', 'Ready'] : ['Todo', 'Refined']
    const status = new Map(ids.map(id => [id, draft]))
    const bodies = new Map<string, string>()
    const prerequisiteAtLaunch: string[] = []
    let failRead = false
    const noSummary = failure === 'summary'
    let parkCard = noSummary ? '10' : undefined
    let failReady = failure !== undefined && !noSummary
    let cycle = false
    const applied = failure === 'unconfirmed' || failure === 'legacy'
    function prepareCard(id: string, skill: string) {
      if (skill === 'pair-capability-classify') return { tier: 'green' }
      if (skill === 'pair-process-refine-story') {
        bodies.set(id, '## Acceptance Criteria\n\n## Technical Analysis\n\n## Assumptions')
        return { riskTag: 'risk:green', openQuestions: [] }
      }
      const body = bodies.get(id) ?? ''
      if (body.includes('**T-2**:')) return { tasks: 2 }
      bodies.set(id, `${body}\n\n## Task Breakdown\n\n- [ ] **T-1**: Add a test`)
      return { tasks: 1 }
    }
    const readSelection = async () => ({
      cards: ids.map(id => ({
        id,
        title: `Story ${id}`,
        body: bodies.get(id) ?? '',
        labels: ['risk:green'],
        status: status.get(id) === draft ? 'Draft' : 'Ready',
        boardState: status.get(id) ?? null,
        closed: false,
        prerequisites: id === '12' || (cycle && id === '10') ? ['9'] : cycle ? ['10'] : [],
      })),
    })
    const workflow: WorkflowHostDependencies = {
      ...deps({}).workflow,
      readSelection,
      board: {
        getState: async id => status.get(id) ?? null,
        async setState(id, value) {
          if (id === '9' && failReady) {
            if (applied) status.set(id, value)
            throw new Error('Ready write unconfirmed')
          }
          status.set(id, value)
        },
      },
      async readResultFacts(step) {
        const id = String(step.inputs['card'])
        if (id === '9' && failRead) throw new Error('tracker unavailable')
        return {
          card: {
            boardStatus: status.get(id) ?? null,
            labels: ['risk:green'],
            body: bodies.get(id) ?? '',
          },
        }
      },
      async runIteration(input) {
        const id = /- card: (\d+)/.exec(input.promptText)?.[1] ?? ''
        const current = status.get(id)
        launched.push(input)
        if (id === '12') prerequisiteAtLaunch.push(states('refinement-9')['tasks'] ?? '')
        if (id === parkCard) {
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result: fenced({ status: 'needs-decision', summary: 'Product decision pending' }),
          })
          return { outcome: 'success', detail: 'terminal event: success' }
        }
        const result = prepareCard(id, skillOf(input.promptText))
        expect(current).toBe(result.tasks === 2 && applied ? ready : draft)
        input.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: fenced({
            status: 'ok',
            summary: 'Prepared',
            boardStatus: current,
            ...result,
          }),
        })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
    }
    const command = parseRunCommand(
      { cwd: project, card: ids.join(','), parallel: '2', verbose: true },
      ['refinement'],
    )
    if (noSummary) {
      const writeFile = fs.writeFileSync
      const summaryWrite = vi.spyOn(fs, 'writeFileSync').mockImplementation((path, content) => {
        if (path.endsWith('/summary.json')) throw new Error('summary write refused')
        return writeFile(path, content)
      })
      await expect(handleRunCommand(command, fs, { workflow })).rejects.toThrow(
        'summary write refused',
      )
      summaryWrite.mockRestore()
      expect(status.get('9')).toBe(ready)
      expect(states('refinement-10')['refine']).toBe('needs-decision')

      cycle = true
      parkCard = undefined
      launched.length = 0
      await expect(handleRunCommand(command, fs, { workflow })).rejects.toThrow(
        'dependency-cycle: #9 → #10 → #9',
      )
      expect(launched).toHaveLength(0)
      return
    }
    async function retryReady() {
      const afterFailure = applied ? ready : draft
      expect(status.get('9')).toBe(afterFailure)
      expect(states('refinement-9')).toEqual({ refine: 'ok', classify: 'ok', tasks: 'failed' })
      expect(lines.some(line => line.includes('#12: waiting'))).toBe(true)
      expect(lines.some(line => line.includes('Ready write unconfirmed'))).toBe(true)
      if (failure === 'legacy') {
        const path = join(runDir('refinement-9'), 'state.json')
        const snapshot = JSON.parse(fs.readFileSync(path)) as {
          steps: { tasks: { pendingSuccess?: unknown } }
        }
        delete snapshot.steps.tasks.pendingSuccess
        fs.writeFileSync(path, JSON.stringify(snapshot))
      }
      failReady = false
      if (failure === 'refused' && stale === undefined) {
        failRead = true
        expect(await handleRunCommand(command, fs, { workflow })).toBe(1)
        expect(lines.some(line => line.includes('tracker unavailable'))).toBe(true)
        expect(launched).toHaveLength(6)
        failRead = false
      }
      if (stale !== undefined) {
        const original = bodies.get('9')!
        bodies.set(
          '9',
          stale === 'tasks'
            ? `${original}\n- [ ] **T-2**: Add another test`
            : original.replace(`## ${stale}`, '## Removed'),
        )
        expect(await handleRunCommand(command, fs, { workflow })).toBe(1)
        expect(states('refinement-9')).toEqual({ refine: 'ok', classify: 'ok', tasks: 'failed' })
        expect(status.get('9')).toBe(afterFailure)
        expect(lines.some(line => line.includes(`${stale}: declared`))).toBe(true)
        expect(launched).toHaveLength(6)
        if (stale !== 'tasks') bodies.set('9', original)
      }
      expect(await handleRunCommand(command, fs, { workflow })).toBe(0)
      expect(states('refinement-9')).toEqual({ refine: 'ok', classify: 'ok', tasks: 'ok' })
      expect(launched).toHaveLength(stale === 'tasks' ? 10 : 9)
    }
    expect(await handleRunCommand(command, fs, { workflow })).toBe(failReady ? 1 : 0)
    if (failReady) await retryReady()
    expect(prerequisiteAtLaunch).toEqual(['ok', 'ok', 'ok'])
    expect([...status.values()]).toEqual([ready, ready, ready])
    expect(new Set(launched.map(step => step.cwd)).size).toBe(3)
    const executions = launched.length
    expect(await handleRunCommand(command, fs, { workflow })).toBe(0)
    expect(launched).toHaveLength(executions)
    const summaries = fs
      .readdirSync(join(project, '.pair/working/runs'))
      .filter(entry => entry.name.startsWith('refinement-selection-'))
    expect(summaries).toHaveLength(1)
    const summary = JSON.parse(
      fs.readFileSync(join(project, '.pair/working/runs', summaries[0]!.name, 'summary.json')),
    ) as { totals: unknown }
    expect(summary.totals).toEqual({ skipped: 3 })
  })
})

it.each([
  { name: 'acyclic dependencies' },
  { name: 'reciprocal dependencies (R744-18)', cycle: true },
  { name: 'a dependency read error (R744-19)', error: 'tracker unavailable' },
  { name: 'a missing dependency result (R744-19)', missing: true },
  {
    name: 'F8 legacy telemetry (#728 AC-3)',
    error: 'tracker unavailable',
    legacy: true,
  },
])('schedules a batch with a completed card and $name', async scenario => {
  const { cycle, error, missing, legacy } = scenario
  expect(await run(['quick'], OK, { card: '9' })).toBe(0)
  launched.length = 0
  const telemetry = join(runDir('quick-9'), 'telemetry.jsonl')
  const historical = { schema: 2, type: 'step', step: 'review', status: 'needs-human' }
  if (legacy) fs.writeFileSync(telemetry, `${JSON.stringify(historical)}\n`)

  const batch = run(
    ['quick'],
    OK,
    { card: '9,10', verbose: true },
    {
      readSelection: async () => ({
        cards: ['9', '10'].map(id => ({
          id,
          title: `Story ${id}`,
          body: '',
          labels: [],
          boardState: null,
          closed: false,
          prerequisites: [],
        })),
        readDependencies: async ids =>
          ids
            .filter(id => id !== '9' || !missing)
            .map(id => ({
              id,
              prerequisites: id === '10' ? ['9'] : cycle ? ['10'] : [],
              ...(id === '9' && error !== undefined && { error }),
            })),
      }),
    },
  )
  if (cycle) {
    await expect(batch).rejects.toThrow('dependency-cycle: #9 → #10 → #9')
    expect(launched).toHaveLength(0)
  } else {
    expect(await batch).toBe(0)
    expect(lines.join('\n')).toContain('#9: skipped — workflow already complete')
    if (error || missing) expect(lines.join('\n')).toContain(error ?? 'dependency facts missing')
    expect(launched.map(step => step.cwd)).toEqual([
      join(project, 'worktrees', '10'),
      join(project, 'worktrees', '10'),
    ])
    if (legacy)
      expect(fs.readFileSync(telemetry)).toBe(
        `${JSON.stringify({ ...historical, status: 'needs-decision' })}\n`,
      )
  }
})

it('#728 AC-3 F4: retries completed-run migration after a failed lock write', async () => {
  expect(await run(['quick'])).toBe(0)
  const telemetry = join(runDir(), 'telemetry.jsonl')
  const lock = join(runDir(), 'run.lock')
  const legacy = '{"schema":2,"type":"step","step":"review","status":"needs-human"}\n'
  const owner = JSON.stringify({ pid: process.pid, host: hostname() })
  fs.writeFileSync(telemetry, legacy)
  fs.writeFileSync(lock, owner)

  const args = [...CLI_ENTRY, 'run', 'quick', '--card', '627', '--cwd', project, '--no-color']
  const invoke = (limited: boolean) => {
    const options = { encoding: 'utf8' as const, timeout: 5_000 }
    const result = limited
      ? spawnSync(
          '/bin/bash',
          ['-c', 'trap "" XFSZ && ulimit -f 0 && exec "$@"', 'bash', process.execPath, ...args],
          options,
        )
      : spawnSync(process.execPath, args, options)
    const output = result.stdout + result.stderr
    expect(result.status, output).toBe(0)
    expect(output).toContain('Run: already complete')
    return output
  }

  invoke(true)
  expect(fs.readFileSync(lock)).toBe(owner)
  expect(fs.readFileSync(telemetry)).toBe(legacy)
  fs.rmSync(lock)

  expect(invoke(true)).toContain('EFBIG')
  expect(fs.readFileSync(telemetry)).toBe(legacy)
  invoke(false)
  expect(fs.readFileSync(telemetry)).toBe(legacy.replace('needs-human', 'needs-decision'))
  expect(fs.existsSync(lock)).toBe(false)
}, 15_000)

it.each([
  { constraint: 'label', options: { filter: 'wanted' }, excluded: { labels: [] } },
  { constraint: 'status (R744-21)', options: { status: 'Ready' }, excluded: { status: 'Draft' } },
  {
    constraint: 'assignee',
    options: { assignee: 'maintainer' },
    excluded: { assignees: ['other'] },
  },
  { constraint: 'closure', options: {}, excluded: { closed: true } },
])(
  'R744-20: excludes a completed card by $constraint before reading dependencies',
  async ({ options, excluded }) => {
    expect(await run(['quick'], OK, { card: '9' })).toBe(0)
    launched.length = 0
    const readDependencies = vi.fn(async (ids: readonly string[]) =>
      ids.map(id => ({ id, prerequisites: [id === '9' ? '10' : '9'] })),
    )
    const exit = await run(
      ['quick'],
      OK,
      { card: '9,10', verbose: true, ...options },
      {
        readSelection: async () => ({
          cards: ['9', '10'].map(id => ({
            id,
            title: `Story ${id}`,
            body: '',
            labels: ['wanted'],
            assignees: ['maintainer'],
            status: 'Ready',
            boardState: null,
            closed: false,
            prerequisites: [],
            ...(id === '9' && excluded),
          })),
          readDependencies,
        }),
      },
    )

    expect(exit).toBe(0)
    expect(readDependencies).toHaveBeenCalledExactlyOnceWith(['10'])
    expect(lines).toContain(
      `  #9: not-applicable — ${excluded.closed ? 'card closed' : 'selection filter'}`,
    )
    expect(lines.join('\n')).toMatch(/#10: done[^\n]*outside selection: #9/)
  },
)

it.each([
  { options: { filter: 'docs' }, applicable: false },
  { options: { status: 'Ready' }, applicable: false },
  { options: { assignee: 'someone-else' }, applicable: false },
  { options: { assignee: '@me' }, applicable: false },
  {
    options: { filter: 'docs,risk:green', status: 'Draft', assignee: 'maintainer' },
    applicable: true,
  },
])(
  'R744-28 (#678 AC-2/AC-3): narrows mapped selection with $options',
  async ({ options, applicable }) => {
    write('pair.config.json', JSON.stringify({ workflows: { quick: {} } }))
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Draft] } }'),
    )
    const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async (
      _platform,
      scope,
    ) => ({
      cards: [
        {
          id: '12',
          title: 'Story 12',
          body: '',
          labels: ['risk:green'],
          assignees: ['maintainer'],
          status: 'Draft',
          boardState: 'Draft',
          closed: false,
          prerequisites: [],
        },
      ],
      ...(scope.assignee === '@me' && { assignee: 'current-user' }),
    })

    expect(await run([], OK, { card: '12', ...options }, { readSelection })).toBe(0)
    if (applicable) expect(states('quick-12')).toEqual({ implement: 'ok', review: 'ok' })
    else {
      expect(lines).toContain('  #12: not-applicable — selection filter')
      expect(launched).toHaveLength(0)
    }
  },
)

it.each([
  { changed: 'labels', refreshed: { labels: [] } },
  { changed: 'status', refreshed: { status: 'Ready', boardState: 'Ready' } },
  { changed: 'assignee', refreshed: { assignees: ['someone-else'] } },
])(
  'R744-28 (#678 AC-2/AC-3): rechecks mapped selection after $changed change',
  async ({ refreshed }) => {
    write('pair.config.json', JSON.stringify({ workflows: { quick: {} } }))
    const card = {
      id: '12',
      title: 'Story 12',
      body: '',
      labels: ['docs'],
      assignees: ['maintainer'],
      status: 'Draft',
      boardState: 'Draft',
      closed: false,
      prerequisites: [],
    }
    const readSelection = vi
      .fn<NonNullable<WorkflowHostDependencies['readSelection']>>()
      .mockResolvedValueOnce({ cards: [card], assignee: 'maintainer' })
      .mockResolvedValue({ cards: [{ ...card, ...refreshed }] })
    const options = { card: '12', filter: 'docs', status: 'Draft', assignee: '@me' }

    expect(await run([], OK, options, { readSelection })).toBe(0)
    expect(lines).toContain('  #12: not-applicable — selection filter')
    expect(launched).toHaveLength(0)
  },
)

it.each([false, true])(
  'R744-08/R744-28: bare-card retry honors narrowing (another match: %s)',
  async other => {
    const draft = 'Draft'
    const ready = 'Ready'
    let boardState = draft
    const body = '## Task Breakdown\n\n- [ ] **T-1**: Add a test'
    write(
      'pair.config.json',
      JSON.stringify({ workflows: { ...(other && { quick: {} }), refinement: {} } }),
    )
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('name: quick', 'name: quick\nselect: { filter: { status: [Ready] } }'),
    )
    write(
      '.pair/adoption/tech/workflows/refinement.yaml',
      `version: 1
name: refinement
select: { filter: { status: [Draft] } }
steps:
  tasks:
    kind: plan-tasks
`,
    )
    write('.claude/skills/pair-process-plan-tasks/SKILL.md', '# Plan tasks\n')
    const workflow = deps(
      {
        ...OK,
        'pair-process-plan-tasks': () =>
          fenced({ status: 'ok', summary: 'Planned', boardStatus: boardState, tasks: 1 }),
      },
      {
        async readSelection(_platform, scope) {
          return {
            ...(scope.assignee === '@me' && { assignee: 'maintainer' }),
            cards: [
              {
                id: '12',
                title: 'Story 12',
                body,
                labels: ['risk:green'],
                assignees: ['maintainer'],
                status: boardState,
                boardState,
                closed: false,
                prerequisites: [],
              },
            ],
          }
        },
        readResultFacts: async () => ({ card: { boardStatus: boardState, labels: [], body } }),
        board: {
          getState: async () => boardState,
          async setState(_id, value) {
            boardState = value
            throw new Error('Ready read-back failed')
          },
        },
      },
    )
    const command = parseRunCommand({ cwd: project, card: '12' }, [])
    expect(await handleRunCommand(command, fs, workflow)).toBe(1)
    expect(boardState).toBe(ready)
    for (const options of [
      { filter: 'docs' },
      { status: 'Review' },
      { assignee: 'someone-else' },
    ]) {
      const excluded = parseRunCommand({ cwd: project, card: '12', ...options }, [])
      lines.length = 0
      expect(await handleRunCommand(excluded, fs, workflow)).toBe(0)
      expect(lines).toContain('  #12: not-applicable — selection filter')
      expect(states('refinement-12')).toEqual({ tasks: 'failed' })
    }
    const resume = parseRunCommand(
      { cwd: project, card: '12', filter: 'risk:green', status: 'Draft', assignee: '@me' },
      [],
    )
    expect(await handleRunCommand(resume, fs, workflow)).toBe(0)
    expect(states('refinement-12')).toEqual({ tasks: 'ok' })
    expect(launched.map(one => skillOf(one.promptText))).toEqual(['pair-process-plan-tasks'])
  },
)

it.each([
  {
    active: 'priority, cost',
    riskTag: 'priority:green',
    labels: ['priority:green', 'cost:red', 'user story'],
    exit: 0,
  },
  {
    active: 'priority, cost, light',
    riskTag: 'priority:green',
    labels: ['priority:green', 'cost:red', 'light'],
    exit: 0,
  },
  {
    active: 'risk',
    riskTag: 'risk:green',
    labels: ['risk:green', 'risk:red'],
    exit: 1,
  },
  {
    active: 'priority',
    riskTag: 'priority:green',
    labels: ['priority:green', 'priority:red'],
    exit: 1,
  },
  {
    active: 'priority',
    riskTag: 'risk:green',
    labels: ['risk:green'],
    exit: 1,
  },
])(
  'R744-27 (#678 AC-7): confirms $riskTag among $labels for Active: $active',
  async ({ active, riskTag, labels, exit }) => {
    write('.pair/adoption/tech/risk-matrix.md', `## Tag Projection\n\nActive: ${active}\n`)
    write(
      '.pair/adoption/tech/workflows/refinement.yaml',
      `version: 1
name: refinement
steps:
  refine:
    kind: refine-story
    with: { mode: autonomous }
`,
    )
    write('.claude/skills/pair-process-refine-story/SKILL.md', '# Refine story\n')
    let boardStatus = 'Draft'
    const body = '## Acceptance Criteria\n\n## Technical Analysis\n\n## Assumptions'
    const skills = {
      'pair-process-refine-story': () =>
        fenced({ status: 'ok', summary: 'Prepared', boardStatus, riskTag, openQuestions: [] }),
    }
    const workflow: Partial<WorkflowHostDependencies> = {
      readResultFacts: async () => ({ card: { boardStatus, labels, body } }),
      board: {
        getState: async () => boardStatus,
        setState: async (_id, state) => {
          boardStatus = state
        },
      },
    }

    expect(await run(['refinement'], skills, {}, workflow)).toBe(exit)
    expect(states('refinement-627')).toEqual({ refine: exit === 0 ? 'ok' : 'failed' })
    if (exit === 1) expect(lines.join('\n')).toContain('riskTag')
  },
)

it.each(['refused', 'unconfirmed'])(
  'R744-25 (#678 AC-9): retries a %s Review transition before completing refinement',
  async failure => {
    write(
      '.pair/adoption/tech/way-of-working.md',
      '## State Mapping\n\n| Board State | Macrostate |\n| --- | --- |\n| Draft | Draft |\n| Review | Review |\n',
    )
    write(
      '.pair/adoption/tech/workflows/refinement.yaml',
      `version: 1
name: refinement
steps:
  refine:
    kind: refine-story
    state: Review
    with: { mode: autonomous }
`,
    )
    write('.claude/skills/pair-process-refine-story/SKILL.md', '# Refine story\n')
    let boardStatus = 'Draft'
    const labels = ['risk:green']
    const body = '## Acceptance Criteria\n\n## Technical Analysis\n\n## Assumptions'
    const setState = vi.fn(async (_id: string, state: string) => {
      boardStatus = state
    })
    setState.mockImplementationOnce(async (_id, state) => {
      if (failure === 'unconfirmed') boardStatus = state
      throw new Error('Review write not confirmed')
    })
    const skills = {
      'pair-process-refine-story': () =>
        fenced({
          status: 'ok',
          summary: 'Prepared',
          boardStatus,
          riskTag: labels[0],
          openQuestions: [],
        }),
    }
    const workflow: Partial<WorkflowHostDependencies> = {
      readResultFacts: async () => ({ card: { boardStatus, labels, body } }),
      board: { getState: async () => boardStatus, setState },
    }
    expect(await run(['refinement'], skills, {}, workflow)).toBe(1)
    expect(states('refinement-627')).toEqual({ refine: 'failed' })
    expect(lines.join('\n')).toContain('Review write not confirmed')
    expect(boardStatus).toBe(failure === 'refused' ? 'Draft' : 'Review')

    expect(await run(['refinement'], skills, {}, workflow)).toBe(0)
    expect(states('refinement-627')).toEqual({ refine: 'ok' })
    expect(boardStatus).toBe('Review')
    expect(setState).toHaveBeenCalledTimes(failure === 'refused' ? 2 : 1)
    expect(launched).toHaveLength(1)
  },
)

it.each([true, false])('R744-09: a minimal board uses the DoR (design flag: %s)', async design => {
  const path = '.pair/adoption/tech/workflows/refinement.yaml'
  write(
    path,
    fs.readFileSync(join(__dirname, '../../../../../packages/knowledge-hub/dataset', path)),
  )
  write(
    '.pair/adoption/tech/way-of-working.md',
    `## State Mapping

| Board State | Macrostate |
| --- | --- |
| Todo | Draft |
| In Progress | In Progress |
| Done | Done |
`,
  )
  for (const skill of ['pair-process-refine-story', 'pair-process-plan-tasks'])
    write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
  const labels = ['risk:green']
  const result = { status: 'ok', summary: 'Prepared', boardStatus: 'Todo' }
  let body = `## Story Statement

As a user
I want to run a workflow
So that I can refine a story

## Acceptance Criteria

## Technical Analysis

${design ? 'Design: not required' : ''}

## Assumptions`
  const setState = vi.fn(async () => {})
  const workflow = deps(
    {
      'pair-process-refine-story': () =>
        fenced({ ...result, riskTag: 'risk:green', openQuestions: [] }),
      'pair-process-plan-tasks': () => {
        body += '\n\n## Task Breakdown\n\n- [ ] **T-1**: Add a test'
        return fenced({ ...result, tasks: 1 })
      },
    },
    {
      readSelection: async () => ({
        cards: [
          {
            id: '12',
            title: 'Story 12',
            body,
            labels,
            status: 'Draft',
            boardState: 'Todo',
            closed: false,
            prerequisites: [],
          },
        ],
      }),
      readResultFacts: async () => ({ card: { boardStatus: 'Todo', labels, body } }),
      board: { getState: async () => 'Todo', setState },
    },
  )
  const command = parseRunCommand({ cwd: project, card: '12' }, ['refinement'])
  expect(await handleRunCommand(command, fs, workflow)).toBe(design ? 0 : 1)
  expect(states('refinement-12')).toEqual({
    refine: 'ok',
    classify: 'ok',
    tasks: design ? 'ok' : 'failed',
  })
  expect(setState).not.toHaveBeenCalled()
  if (design) {
    expect(await handleRunCommand(command, fs, workflow)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-refine-story',
      'pair-capability-classify',
      'pair-process-plan-tasks',
    ])
  } else expect(lines.some(line => line.includes('unmet: Design flag'))).toBe(true)
})

function minimalRefinementBoard() {
  const path = '.pair/adoption/tech/workflows/refinement.yaml'
  write(
    path,
    fs.readFileSync(join(__dirname, '../../../../../packages/knowledge-hub/dataset', path)),
  )
  for (const skill of ['pair-process-refine-story', 'pair-process-plan-tasks'])
    write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
  write(
    '.pair/adoption/tech/way-of-working.md',
    `- \`pm-tool\`: \`filesystem\`

## Git Workflow

- \`code-host\`: \`github\`

## State Mapping

| Board State | Macrostate |
| --- | --- |
| Todo | Draft |
| In Progress | In Progress |
| Done | Done |
`,
  )
  const skill = '.claude/skills/pair-capability-workflow'
  write(`${skill}/SKILL.md`, '# Cycle\n')
  fs.symlinkSync(
    join(__dirname, '../../../../../', skill, 'scripts'),
    join(project, skill, 'scripts'),
  )
  return '.pair/adoption/product/backlog/03-user-stories/not-started'
}

const STORY_BEFORE_TASKS = `# Prepared story

**Status**: Todo

## Story Statement

As a maintainer
I want Draft selection
So that I can refine unfinished stories

## Technical Analysis

Design: not required
`

const STORY_TASKS = '\n## Task Breakdown\n\n- [ ] **T-1**: Verify workflow selection\n'

it('R744-12 (#678 AC-2): Draft selection excludes cards that meet the DoR on a minimal board', async () => {
  const backlog = minimalRefinementBoard()
  write(`${backlog}/12.md`, STORY_BEFORE_TASKS + STORY_TASKS)
  write(`${backlog}/13.md`, '# Draft story\n\n**Status**: Todo\n')

  const command = parseRunCommand({ cwd: project, card: '12,13', dryRun: true }, ['refinement'])
  expect(await handleRunCommand(command, fs), lines.join('\n')).toBe(0)
  expect(lines, lines.join('\n')).toContain('  Dry run: 13; parallel 1. Nothing was launched.')
  expect(lines).toContain('  #12: not-applicable — selection filter')
})

it.each(['refine', 'tasks'])(
  'R744-13 (#678 AC-6): timed-out %s stays eligible on a minimal board',
  async step => {
    const backlog = minimalRefinementBoard()
    const card = `${backlog}/12.md`
    const body =
      STORY_BEFORE_TASKS + '\n**Labels**: risk:green\n\n## Acceptance Criteria\n\n## Assumptions\n'
    const ready = body + STORY_TASKS
    write(card, step === 'refine' ? ready.replace('Design: not required', '') : body)
    const facts = { boardStatus: 'Todo', labels: ['risk:green'] }
    const result = { status: 'ok', summary: 'Prepared', boardStatus: facts.boardStatus }
    const refine = vi.fn<FakeSkill>(() =>
      fenced({ ...result, riskTag: 'risk:green', openQuestions: [] }),
    )
    const plan = vi.fn<FakeSkill>(() => fenced({ ...result, tasks: 1 }))
    const interrupted = step === 'refine' ? refine : plan
    interrupted.mockImplementationOnce(() => {
      write(card, ready)
      return undefined
    })
    const workflow = deps(
      {
        'pair-process-refine-story': refine,
        'pair-process-plan-tasks': plan,
      },
      {
        readResultFacts: async () => ({
          card: { ...facts, body: fs.readFileSync(join(project, card)) },
        }),
        board: { getState: async () => facts.boardStatus, setState: async () => {} },
      },
    )
    const options = { cwd: project, card: '12,13', filter: 'risk:green', verbose: true }
    write(`${backlog}/13.md`, STORY_BEFORE_TASKS + STORY_TASKS)
    const command = parseRunCommand(options, ['refinement'])
    expect(await handleRunCommand(command, fs, workflow), lines.join('\n')).toBe(1)
    expect(vi.mocked(process.stdout.write).mock.calls.flat().join('')).toMatch(/stage #12 refine/)
    expect(states('refinement-12')).toEqual(
      step === 'refine'
        ? { refine: 'failed', classify: 'pending', tasks: 'pending' }
        : { refine: 'ok', classify: 'ok', tasks: 'failed' },
    )

    write(card, ready.replace('risk:green', 'risk:yellow'))
    expect(await handleRunCommand(command, fs, workflow), lines.join('\n')).toBe(0)
    expect(lines).toContain('  #12: not-applicable — selection filter')
    expect(interrupted).toHaveBeenCalledTimes(1)

    write(card, ready)
    expect(await handleRunCommand(command, fs, workflow), lines.join('\n')).toBe(0)
    expect(states('refinement-12')).toEqual({ refine: 'ok', classify: 'ok', tasks: 'ok' })
    expect(interrupted).toHaveBeenCalledTimes(2)
  },
)

it.each(['batch', 'single card'])(
  'R744-16 (#678 AC-6): %s resumes after successful refinement on a minimal board',
  async route => {
    const backlog = minimalRefinementBoard()
    const card = `${backlog}/12.md`
    const ready =
      STORY_BEFORE_TASKS +
      '\n**Labels**: risk:green\n\n## Acceptance Criteria\n\n## Assumptions\n' +
      STORY_TASKS
    write(card, ready.replace('Design: not required', ''))
    write(`${backlog}/13.md`, STORY_BEFORE_TASKS + STORY_TASKS)
    const file = join(project, '.pair/adoption/tech/workflows/refinement.yaml')
    const snapshot = { files: fs, dir: runDir('refinement-12') }
    const withCheck = route === 'single card'
    let text = fs.readFileSync(file)
    if (withCheck) {
      text = text.replace('  classify:', '  check: { kind: generic, skill: my-skill }\n  classify:')
      fs.writeFileSync(file, text)
    }
    const result = { status: 'ok', summary: 'Prepared', boardStatus: 'Todo' }
    await start(snapshot, { file, text }, { card: '12' })
    await next(snapshot)
    write(card, ready)
    await record(snapshot, 'refine', { ...result, riskTag: 'risk:green', openQuestions: [] })
    if (withCheck) {
      await next(snapshot)
      await record(snapshot, 'check', {
        status: 'failed',
        summary: 'No result',
        reason: 'engine-error',
      })
    }
    expect(states('refinement-12')).toEqual({
      refine: 'ok',
      classify: 'pending',
      ...(withCheck && { check: 'failed' }),
      tasks: 'pending',
    })

    let assignees = ['maintainer']
    const workflow = deps(
      {
        'my-skill': () => fenced({ status: 'ok', summary: 'Checked' }),
        'pair-process-plan-tasks': () => fenced({ ...result, tasks: 1 }),
      },
      {
        async readSelection(at, scope) {
          const selection = await readWorkflowCards(at, scope)
          return { ...selection, cards: selection.cards.map(card => ({ ...card, assignees })) }
        },
        readResultFacts: async () => ({
          card: { boardStatus: 'Todo', labels: ['risk:green'], body: ready },
        }),
        board: { getState: async () => 'Todo', setState: async () => {} },
      },
    )
    const command = parseRunCommand(
      {
        cwd: project,
        card: withCheck ? '12' : '12,13',
        ...(withCheck ? {} : { filter: 'risk:green', assignee: 'maintainer' }),
      },
      ['refinement'],
    )
    if (!withCheck) {
      write(card, ready.replace('risk:green', 'risk:yellow'))
      expect(await handleRunCommand(command, fs, workflow)).toBe(0)
      expect(launched).toHaveLength(0)

      write(card, ready)
      assignees = ['other']
      expect(await handleRunCommand(command, fs, workflow)).toBe(0)
      expect(launched).toHaveLength(0)
      assignees = ['maintainer']
    }
    expect(await handleRunCommand(command, fs, workflow), lines.join('\n')).toBe(0)
    expect(states('refinement-12'), lines.join('\n')).toEqual({
      refine: 'ok',
      classify: 'ok',
      ...(withCheck && { check: 'ok' }),
      tasks: 'ok',
    })
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      ...(withCheck ? ['my-skill'] : []),
      'pair-capability-classify',
      'pair-process-plan-tasks',
    ])
  },
)

function fakeWorkflowBoard(boardFailure?: string, failSelected = false) {
  write(
    '.pair/adoption/tech/way-of-working.md',
    REGISTRY + '\n- `pm-tool`: `github`\n- `pm-project`: `Pair`\n',
  )
  const skill = '.claude/skills/pair-capability-workflow'
  write(`${skill}/SKILL.md`, '# Cycle\n')
  fs.symlinkSync(
    join(__dirname, '../../../../../', skill, 'scripts'),
    join(project, skill, 'scripts'),
  )
  const reads = join(project, 'dependencies.log')
  const gh = join(project, 'gh')
  write(
    'gh',
    `#!/bin/sh
case "$1 $2" in
  'repo view') printf 'acme/pair' ;;
  'project list')
    printf '%s' '${JSON.stringify({ projects: boardFailure ? [{ id: 'P1', title: 'Pair' }] : [] })}'
    ;;
  'issue view')
    for arg do [ "$arg" != '-q' ] || exit 0; done
    labels='[]'
    if [ "$3" = '9' ]; then labels='[{"name":"wanted"}]'; fi
    printf '{"title":"Story %s","body":"","labels":%s,"state":"OPEN"}' "$3" "$labels"
    ;;
  'api graphql')
    for arg do
      if [ "$arg" = "n=$PAIR_TEST_BOARD_OUTAGE" ]; then
        printf 'HTTP 503\\nRetry-After: 0\\n' >&2
        exit 1
      fi
    done
    printf '%s' '{"data":{"repository":{"issue":{"projectItems":{"nodes":[{"project":{"id":"P1"},"fieldValueByName":{"name":"Draft"}}]}}}}}'
    ;;
  "api "*/dependencies/blocked_by[?]*)
    case "$2" in
      */issues/9/*) card=9 ;;
      */issues/10/*) card=10 ;;
      *) exit 3 ;;
    esac
    printf '%s\\n' "$card" >> "$PAIR_TEST_DEPENDENCY_READS"
    if [ "$card" = '10' ] || ${failSelected}; then
      printf 'dependency unavailable' >&2
      exit 1
    fi
    printf '[]'
    ;;
  *) exit 3 ;;
esac
`,
  )
  fs.chmodSync(gh, 0o755)
  vi.stubEnv('PAIR_GH_BIN', gh)
  vi.stubEnv('PAIR_TEST_BOARD_OUTAGE', boardFailure)
  vi.stubEnv('PAIR_TEST_DEPENDENCY_READS', reads)
  return reads
}

it.each<{
  failSelected?: boolean
  status?: 'Draft'
  configuredStatus?: 'Ready'
  boardFailure?: '9' | '10'
  error?: RegExp
}>([
  {},
  { failSelected: true, error: /#9: failed — dependency unavailable/ },
  { status: 'Draft', error: /#9: failed — board-unresolved/ },
  { status: 'Draft', configuredStatus: 'Ready' },
  { boardFailure: '10' },
  {
    status: 'Draft',
    boardFailure: '9',
    error: /#9: failed — board-unreadable: .* after 4 attempts: HTTP 503/,
  },
])(
  'R744-05/R744-10/R744-14: filter before failures ($failSelected, $status, $configuredStatus, $boardFailure)',
  async ({ failSelected = false, status, configuredStatus, boardFailure, error }) => {
    if (configuredStatus)
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${QUICK}select: { filter: { status: [${configuredStatus}] } }\n`,
      )
    const reads = fakeWorkflowBoard(boardFailure, failSelected)
    try {
      const command = parseRunCommand(
        {
          cwd: project,
          card: '9,10',
          filter: 'wanted',
          dryRun: true,
          ...(status !== undefined && { status }),
        },
        ['quick'],
      )
      expect(await handleRunCommand(command, fs), lines.join('\n')).toBe(error ? 1 : 0)
      expect(lines.some(line => line.includes('#10: not-applicable'))).toBe(true)
      if (error) expect(lines.join('\n')).toMatch(error)
      if (configuredStatus)
        expect(lines.some(line => line.includes('#9: not-applicable'))).toBe(true)
      if (status) expect(fs.existsSync(reads)).toBe(false)
      else expect(fs.readFileSync(reads)).toBe('9\n')
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

it('R744-15: resumes a status-conditioned step after a board outage', async () => {
  fakeWorkflowBoard('9')
  try {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
steps:
  label: { kind: generic, skill: my-skill, when: { has: [wanted] } }
  excluded: { kind: generic, skill: my-skill, when: { has: [missing], status: [Draft] } }
  check: { kind: generic, skill: my-skill, when: { status: [Draft] } }
  ready: { kind: generic, skill: my-skill, when: { status: [Ready] } }
`,
    )
    const skills = { 'my-skill': () => fenced({ status: 'ok', summary: 'Checked' }) }
    const options = { card: '9' }
    expect(await run(['quick'], skills, options), lines.join('\n')).toBe(1)
    expect(lines.join('\n')).toMatch(
      /Run: failed at step check .*board-unreadable: .* after 4 attempts: HTTP 503/,
    )
    expect(states('quick-9')).toEqual({
      label: 'ok',
      excluded: 'skipped',
      check: 'pending',
      ready: 'pending',
    })
    expect(launched).toHaveLength(1)

    vi.stubEnv('PAIR_TEST_BOARD_OUTAGE', undefined)
    expect(await run(['quick'], skills, options), lines.join('\n')).toBe(0)
    expect(states('quick-9')).toEqual({
      label: 'ok',
      excluded: 'skipped',
      check: 'ok',
      ready: 'skipped',
    })
    expect(launched).toHaveLength(2)
  } finally {
    vi.unstubAllEnvs()
  }
})

// The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

// Gate commands (`true`/`false`) run through the host-process boundary, faked; every other host command stays real until its cases move to the integration lane.
vi.mock('./host-process', async importOriginal => {
  const actual = await importOriginal<typeof import('./host-process')>()
  const { fakeHostProcess } = await import('../../test-utils/fake-host-process.js')
  return {
    ...actual,
    runHostProcess: (bin: string, args: readonly string[], ...rest: unknown[]) =>
      bin === 'sh' && args[0] === '-c'
        ? fakeHostProcess(bin, args)
        : (actual.runHostProcess as (...a: unknown[]) => unknown)(bin, args, ...rest),
  }
})
