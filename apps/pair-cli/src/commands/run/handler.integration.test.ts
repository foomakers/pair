import { expect, it, vi, afterEach, beforeEach, describe } from 'vitest'
import { tmpdir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import {
  fileSystemService as fs,
  fileSystemService as disk,
  InMemoryFileSystemService,
  MockHttpClientService,
} from '@pair/content-ops'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import { parse } from 'yaml'
import { createHash } from 'node:crypto'
import {
  expandedWorkflowSource,
  next,
  record,
  start,
  validate,
  readGateRegistry,
  readGateTargets,
} from '@pair/workflows'
import type { WorkflowHostDependencies } from './workflow-host'
import { isSafePromptText } from './prompt-safety'
import AdmZip from 'adm-zip'
import { runCli } from '../../cli'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { CLI_ENTRY } from '../../test-utils/cli-entry'
import type { SpawnIterationInput } from './spawn'
import { readWorkflowCards } from './workflow-selection'

const inventory = vi.hoisted(() =>
  vi.fn<
    (cwd: string, bin: string, args: readonly string[], messages: readonly object[]) => unknown
  >(),
)
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))
vi.mock('@pair/workflows/worktree/inventory-process', () => ({ inventoryRequest: inventory }))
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

describe('workflow-project-kinds.integration', () => {
  const KIND = `version: 1
name: scan
skill: my-skill
outputs:
  required: [severity]
  properties: { severity: { enum: [low, high] } }
`
  const WORKFLOW = `version: 1
name: root
steps:
  scan: { kind: scan }
  after: { kind: generic, skill: my-skill, when: { output: scan.severity, is: [high] } }
`

  function project() {
    const dir = fs.mkdtempSync(join(tmpdir(), 'pair-project-kinds-'))
    const write = (path: string, text: string) => {
      fs.mkdirSync(join(dir, path, '..'), { recursive: true })
      fs.writeFileSync(join(dir, path), text)
    }
    write('.claude/skills/my-skill/SKILL.md', '# skill\n')
    write('.pair/adoption/tech/workflows/root.yaml', WORKFLOW)
    write('.pair/adoption/tech/kinds/scan.yaml', KIND)
    return { dir, write }
  }

  function run(dir: string, replies: string[], flags: object = {}, name = 'root') {
    const lines: string[] = []
    const log = (...args: unknown[]) => void lines.push(args.join(' '))
    vi.spyOn(console, 'log').mockImplementation(log)
    vi.spyOn(console, 'error').mockImplementation(log)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const messages: string[] = []
    const exec = () =>
      handleRunCommand(parseRunCommand({ card: '717', cwd: dir, ...flags }, [name]), fs, {
        workflow: {
          readCard: async () => ({ title: 'A card' }),
          engineAvailable: () => true,
          prepareWorktree: async () => dir,
          runIteration: async input => {
            messages.push(input.promptText)
            const reply = replies[messages.length - 1] ?? '{"status":"ok","summary":"done"}'
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: `\`\`\`json\n${reply}\n\`\`\``,
            })
            return { outcome: 'success', detail: 'success' }
          },
        },
      })
    return { exec, lines, messages }
  }

  it('runs a step of a project kind and routes on its declared output (#717 AC-3, AC-4)', async () => {
    const { dir } = project()
    try {
      const { exec, messages } = run(dir, ['{"status":"ok","summary":"s","severity":"high"}'])
      expect(await exec()).toBe(0)
      expect(messages).toHaveLength(2)
      expect(messages[0]).toContain('severity')
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails a project kind step with a missing output as invalid-result (#717 AC-4)', async () => {
    const { dir } = project()
    try {
      const { exec, messages } = run(dir, ['{"status":"ok","summary":"s"}'])
      expect(await exec()).toBe(1)
      expect(messages).toHaveLength(1)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resumes with the frozen kind declaration and warns the file changed (#717 AC-8)', async () => {
    const { dir, write } = project()
    try {
      const first = run(dir, ['{"status":"failed","summary":"retry","reason":"retry"}'])
      expect(await first.exec()).toBe(1)
      vi.restoreAllMocks()
      write(
        '.pair/adoption/tech/kinds/scan.yaml',
        'version: 1\nname: scan\nskill: my-skill\nbogus: 1\n',
      )
      const second = run(dir, ['{"status":"ok","summary":"s","severity":"low"}'])
      expect(await second.exec()).toBe(0)
      expect(second.lines.some(line => line.includes('project kind files changed'))).toBe(true)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses an unknown kind before any launch, listing both kind sets (#717 AC-7)', async () => {
    const { dir, write } = project()
    try {
      write('.pair/adoption/tech/workflows/root.yaml', WORKFLOW.replace('kind: scan', 'kind: nope'))
      const { exec, lines, messages } = run(dir, [])
      expect(await exec()).toBe(1)
      expect(messages).toHaveLength(0)
      expect(lines.join('\n')).toMatch(/unknown kind 'nope'.*implement.*scan/s)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  const COPY = `version: 1
name: quick
steps:
  implement: { kind: generic, skill: my-skill }
  review: { kind: generic, skill: my-skill }
`

  /** Runs `name` of a fixture project that holds `files`, with a fake skill; the exit code and output. */
  async function customized(files: Record<string, string>, name: string, flags: object = {}) {
    const { dir, write } = project()
    try {
      for (const [path, text] of Object.entries(files)) write(path, text)
      const { exec, lines, messages } = run(dir, [], flags, name)
      return { code: await exec(), lines: lines.join('\n'), launches: messages.length, dir }
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it('names the project file a dry run resolved, not the KB default (#717 AC-1)', async () => {
    const { code, lines, dir } = await customized(
      { '.pair/adoption/tech/workflows/quick.yaml': COPY },
      'quick',
      { dryRun: true },
    )
    expect(code).toBe(0)
    expect(lines).toContain(join(dir, '.pair/adoption/tech/workflows/quick.yaml'))
  })

  it('runs a workflow that includes a shipped one between its own steps (#717 AC-2)', async () => {
    const { code, launches } = await customized(
      {
        '.pair/adoption/tech/workflows/mine.yaml':
          'version: 1\nname: mine\nsteps:\n  before: { kind: generic, skill: my-skill }\n  inner: { kind: generic, uses: shared }\n  after: { kind: generic, skill: my-skill }\n',
        '.pair/adoption/tech/workflows/shared.yaml':
          'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      },
      'mine',
    )
    expect(code).toBe(0)
    expect(launches).toBe(3)
  })

  it('runs a project copy of a shipped workflow with a step removed (#717 AC-2)', async () => {
    const { code, launches } = await customized(
      { '.pair/adoption/tech/workflows/quick.yaml': COPY },
      'quick',
    )
    expect(code).toBe(0)
    expect(launches).toBe(2)
  })
})

describe('workflow-include.integration', () => {
  it.each([false, true])(
    'expands includes before freezing and execution (699 AC-1/8), loop=%s',
    async loop => {
      const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-'))
      const write = (path: string, text: string) => {
        const target = join(project, path)
        fs.mkdirSync(join(target, '..'), { recursive: true })
        fs.writeFileSync(target, text)
      }
      try {
        write('.claude/skills/my-skill/SKILL.md', '# skill\n')
        write(
          '.pair/adoption/tech/workflows/root.yaml',
          loop
            ? 'version: 1\nname: root\nsteps:\n  repeat:\n    kind: loop\n    until: shared\n    max: 1\n    on-max: fail\n    steps:\n      shared: { kind: generic, uses: shared }\n'
            : 'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
        )
        write(
          '.pair/adoption/tech/workflows/shared.yaml',
          'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
        )
        const prompts: string[] = []
        const output: string[] = []
        vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
          output.push(args.join(' '))
        })
        vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
          output.push(args.join(' '))
        })
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
        const result = await handleRunCommand(
          parseRunCommand({ card: '699', cwd: project }, ['root']),
          fs,
          {
            workflow: {
              readCard: async () => ({ title: 'A card' }),
              engineAvailable: () => true,
              prepareWorktree: async () => project,
              runIteration: async input => {
                prompts.push(input.promptText)
                input.onEvent?.({
                  type: 'result',
                  subtype: 'success',
                  result: '```json\n{"status":"ok","summary":"done"}\n```',
                })
                return { outcome: 'success', detail: 'success' }
              },
            },
          },
        )
        expect(result, output.join('\n')).toBe(0)
        expect(prompts).toHaveLength(1)
        expect(prompts[0]).toContain('my-skill')
        const frozen = fs.readFileSync(join(project, '.pair/working/runs/root-699/workflow.yaml'))
        expect(frozen).toContain('shared/work')
        expect(frozen).not.toContain('uses: shared')
      } finally {
        fs.rmSync(project, { recursive: true, force: true })
      }
    },
  )

  afterEach(() => vi.restoreAllMocks())

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-configuration.integration', () => {
  it.each([false, true])('applies included settings (699 AC-5, INC-05), alias=%s', async alias => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-config-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    const models: (string | undefined)[] = []
    try {
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
      )
      write(
        '.pair/adoption/tech/workflows/shared.yaml',
        alias
          ? 'version: 1\nname: shared\naliases:\n  worker: { model: chosen-model }\nsteps:\n  work: { kind: generic, skill: my-skill, alias: worker }\n'
          : 'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      write(
        '.pair/adoption/tech/configurations/mine.yaml',
        alias
          ? 'version: 1\nname: mine\ndefaults: { engine: claude, model: default-model }\n'
          : 'version: 1\nname: mine\ndefaults: { engine: claude, model: default-model }\nsteps:\n  shared/work: { model: chosen-model }\n',
      )
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const result = await handleRunCommand(
        parseRunCommand({ card: '699', cwd: project, config: 'mine' }, ['root']),
        fs,
        {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              models.push(input.model)
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: '```json\n{"status":"ok","summary":"done"}\n```',
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        },
      )
      expect(result).toBe(0)
      expect(models).toEqual(['chosen-model'])
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-preview.integration', () => {
  it('previews the expanded IDs in frozen execution order (699 AC-6)', async () => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-preview-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    const lines: string[] = []
    let launches = 0
    try {
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  first: { kind: generic, skill: my-skill }\n  shared: { kind: generic, uses: shared }\n  last: { kind: generic, skill: my-skill }\n',
      )
      write(
        '.pair/adoption/tech/workflows/shared.yaml',
        'version: 1\nname: shared\nsteps:\n  one: { kind: generic, skill: my-skill }\n  two: { kind: generic, skill: my-skill }\n',
      )
      vi.spyOn(console, 'log').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(console, 'error').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const run = (dryRun: boolean) =>
        handleRunCommand(parseRunCommand({ card: '699', cwd: project, dryRun }, ['root']), fs, {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              launches++
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: '```json\n{"status":"ok","summary":"done"}\n```',
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        })
      expect(await run(true), lines.join('\n')).toBe(0)
      expect(launches).toBe(0)
      const preview = lines.flatMap(line => {
        const match = /^ {2}([\w/-]+): generic\b/.exec(line)
        return match ? [match[1]] : []
      })
      expect(await run(false), lines.join('\n')).toBe(0)
      const frozen = parse(
        fs.readFileSync(join(project, '.pair/working/runs/root-699/workflow.yaml')),
      ) as {
        steps: Record<string, unknown>
      }
      expect(Object.keys(frozen.steps)).toEqual(['first', 'shared/one', 'shared/two', 'last'])
      expect(preview).toEqual(Object.keys(frozen.steps))
    } finally {
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  afterEach(() => vi.restoreAllMocks())

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-restart.integration', () => {
  it('restarts without retaining the previous include sources (699 AC-7)', async () => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-restart-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    try {
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
      )
      write(
        '.pair/adoption/tech/workflows/shared.yaml',
        'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const run = (restart: boolean) =>
        handleRunCommand(parseRunCommand({ card: '699', cwd: project, restart }, ['root']), fs, {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: '```json\n{"status":"ok","summary":"done"}\n```',
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        })
      expect(await run(false)).toBe(0)
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      expect(await run(true)).toBe(0)
      const manifest = join(project, '.pair/working/runs/root-699/sources.json')
      expect(fs.existsSync(manifest) && fs.readFileSync(manifest)).not.toContain('shared.yaml')
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-resume.integration', () => {
  it('resumes the frozen workflow when an included source becomes invalid (699 AC-7)', async () => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-resume-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    const lines: string[] = []
    let launches = 0
    try {
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
      )
      write(
        '.pair/adoption/tech/workflows/shared.yaml',
        'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      vi.spyOn(console, 'log').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(console, 'error').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const run = () =>
        handleRunCommand(parseRunCommand({ card: '699', cwd: project }, ['root']), fs, {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              launches++
              const result =
                launches === 1
                  ? '{"status":"failed","summary":"retry","reason":"retry"}'
                  : '{"status":"ok","summary":"done"}'
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: `\`\`\`json\n${result}\n\`\`\``,
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        })
      expect(await run()).toBe(1)
      write('.pair/adoption/tech/workflows/shared.yaml', 'invalid: [')
      expect(await run()).toBe(0)
      expect(launches).toBe(2)
      expect(lines.some(line => line.includes('included workflow sources changed'))).toBe(true)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-root-resume.integration', () => {
  it.each([false, true])(
    'warns on changed sources while resuming (699 AC-7, INC-06), rootOnly=%s',
    async rootOnly => {
      const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-resume-'))
      const write = (path: string, text: string) => {
        const target = join(project, path)
        fs.mkdirSync(join(target, '..'), { recursive: true })
        fs.writeFileSync(target, text)
      }
      const lines: string[] = []
      let launches = 0
      try {
        write('.claude/skills/my-skill/SKILL.md', '# skill\n')
        write(
          '.pair/adoption/tech/workflows/root.yaml',
          'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
        )
        write(
          '.pair/adoption/tech/workflows/shared.yaml',
          'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
        )
        vi.spyOn(console, 'log').mockImplementation(
          (...args: unknown[]) => void lines.push(args.join(' ')),
        )
        vi.spyOn(console, 'error').mockImplementation(
          (...args: unknown[]) => void lines.push(args.join(' ')),
        )
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
        const run = () =>
          handleRunCommand(parseRunCommand({ card: '699', cwd: project }, ['root']), fs, {
            workflow: {
              readCard: async () => ({ title: 'A card' }),
              engineAvailable: () => true,
              prepareWorktree: async () => project,
              runIteration: async input => {
                launches++
                const result =
                  launches === 1
                    ? '{"status":"failed","summary":"retry","reason":"retry"}'
                    : '{"status":"ok","summary":"done"}'
                input.onEvent?.({
                  type: 'result',
                  subtype: 'success',
                  result: `\`\`\`json\n${result}\n\`\`\``,
                })
                return { outcome: 'success', detail: 'success' }
              },
            },
          })
        expect(await run()).toBe(1)
        if (rootOnly)
          write(
            '.pair/adoption/tech/workflows/root.yaml',
            'version: 1\nname: root\nsteps:\n  renamed: { kind: generic, uses: shared }\n',
          )
        if (!rootOnly) write('.pair/adoption/tech/workflows/shared.yaml', 'invalid: [')
        if (!rootOnly) {
          const preview = await handleRunCommand(
            parseRunCommand({ card: '699', cwd: project, dryRun: true }, ['root']),
            fs,
            {},
          )
          expect(preview).toBe(1)
          write('.pair/adoption/tech/workflows/root.yaml', 'invalid: [')
        }
        expect(await run()).toBe(0)
        expect(launches).toBe(2)
        expect(lines.some(line => line.includes('included workflow sources changed'))).toBe(true)
      } finally {
        vi.restoreAllMocks()
        fs.rmSync(project, { recursive: true, force: true })
      }
    },
  )

  it('does not report source drift for an unchanged ordinary loop (INC-10)', async () => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-loop-resume-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    const lines: string[] = []
    let succeeds = false
    try {
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        `version: 1
name: root
steps:
  loop:
    kind: loop
    until: work
    max: 2
    on-max: fail
    steps:
      work: { kind: generic, skill: my-skill }
`,
      )
      vi.spyOn(console, 'log').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(console, 'error').mockImplementation(
        (...args: unknown[]) => void lines.push(args.join(' ')),
      )
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const run = () =>
        handleRunCommand(parseRunCommand({ card: '699', cwd: project }, ['root']), fs, {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              const result = !succeeds
                ? '{"status":"failed","summary":"retry","reason":"retry"}'
                : '{"status":"ok","summary":"done"}'
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: `\`\`\`json\n${result}\n\`\`\``,
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        })
      await run()
      const runDir = join(project, '.pair/working/runs/root-699')
      const original = fs.readFileSync(join(project, '.pair/adoption/tech/workflows/root.yaml'))
      const statePath = join(runDir, 'state.json')
      const state = JSON.parse(fs.readFileSync(statePath))
      state.workflow.hash = `sha256:${createHash('sha256').update(original).digest('hex')}`
      fs.writeFileSync(statePath, JSON.stringify(state))
      fs.writeFileSync(join(runDir, 'workflow.yaml'), original)
      fs.rmSync(join(runDir, 'sources.json'), { force: true })
      succeeds = true
      await run()
      expect(lines.some(line => line.includes('changed after this run started'))).toBe(false)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-include-sources.integration', () => {
  const platforms = ['darwin', 'linux'] as const

  it.each(platforms)('records include source hashes on platform %s (699 AC-7)', async platform => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-include-sources-'))
    const write = (path: string, text: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, text)
    }
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    ) as PropertyDescriptor
    try {
      Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform })
      write('.claude/skills/my-skill/SKILL.md', '# skill\n')
      write(
        '.pair/adoption/tech/workflows/root.yaml',
        'version: 1\nname: root\nsteps:\n  shared: { kind: generic, uses: shared }\n',
      )
      write(
        '.pair/adoption/tech/workflows/shared.yaml',
        'version: 1\nname: shared\nsteps:\n  work: { kind: generic, skill: my-skill }\n',
      )
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const result = await handleRunCommand(
        parseRunCommand({ card: '699', cwd: project }, ['root']),
        fs,
        {
          workflow: {
            readCard: async () => ({ title: 'A card' }),
            engineAvailable: () => true,
            prepareWorktree: async () => project,
            runIteration: async input => {
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: '```json\n{"status":"ok","summary":"done"}\n```',
              })
              return { outcome: 'success', detail: 'success' }
            },
          },
        },
      )
      expect(result).toBe(0)
      const sources = fs.readFileSync(join(project, '.pair/working/runs/root-699/sources.json'))
      expect(JSON.parse(sources)).toEqual({
        [join(project, '.pair/adoption/tech/workflows/root.yaml')]:
          expect.stringMatching(/^[0-9a-f]{64}$/),
        [join(project, '.pair/adoption/tech/workflows/shared.yaml')]:
          expect.stringMatching(/^[0-9a-f]{64}$/),
      })
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform)
      fs.rmSync(project, { recursive: true, force: true })
    }
  })

  afterEach(() => vi.restoreAllMocks())

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-discovery-703.integration', () => {
  const shipped = resolve(
    __dirname,
    '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/workflows',
  )
  let project = ''
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(project, { recursive: true, force: true })
  })

  // #703 AC-7: shipped `discovery` = brainstorm → each: cards uses: refinement; summary lists each card.
  it('#703 AC-7: shipped discovery refines each produced Draft story and lists every card outcome', async () => {
    project = fs.mkdtempSync(join(tmpdir(), 'pair-discovery-'))
    const write = (path: string, content: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, content)
    }
    const text = fs.readFileSync(join(shipped, 'discovery.yaml'))
    // Stub refinement: real one needs tracker confirmation facts, outside this fake-host test.
    const refinement = `version: 1
name: refinement
steps:
  refine: { kind: generic, skill: my-skill }
`
    write('.pair/adoption/tech/workflows/discovery.yaml', text)
    write('.pair/adoption/tech/workflows/refinement.yaml', refinement)
    write('.claude/skills/pair-process-brainstorm/SKILL.md', '# brainstorm\n')
    write('.claude/skills/my-skill/SKILL.md', '# refine\n')
    const root = { files: fs, dir: join(project, '.pair/working/runs/discovery-627') }
    const original = { text, file: 'discovery.yaml' }
    const expansion = validate(text, original.file, {
      skillExists: name => name !== 'refinement',
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name =>
        name === 'refinement' ? { file: 'refinement.yaml', text: refinement } : undefined,
    })
    expect(expansion.errors).toEqual([])
    const real = validate(text, original.file, {
      skillExists: name => name !== 'refinement',
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name =>
        name === 'refinement'
          ? { file: 'refinement.yaml', text: fs.readFileSync(join(shipped, 'refinement.yaml')) }
          : undefined,
    })
    expect(real.errors).toEqual([])
    await start(root, expandedWorkflowSource(expansion.workflow!, original), { card: '627' })
    await next(root)
    await record(root, 'brainstorm', { status: 'ok', summary: 'done', cards: ['21', '22', '23'] })
    const launches: string[] = []
    const cards = [
      { id: '21', labels: ['user story'] },
      { id: '22', labels: ['user story'] },
      { id: '23', labels: ['epic'] },
    ].map(card => ({
      ...card,
      title: card.id,
      body: '',
      status: 'Draft',
      boardState: 'Draft',
      closed: false,
      prerequisites: [],
    }))
    const workflow: WorkflowHostDependencies = {
      engineAvailable: () => true,
      readCard: async () => ({ title: 'card' }),
      readSelection: async () => ({ cards }),
      prepareWorktree: async () => project,
      runIteration: async input => {
        launches.push(/- card: (\d+)/.exec(input.promptText)?.[1] ?? '')
        input.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: '```json\n{"status":"ok","summary":"done"}\n```',
        })
        return { outcome: 'success', detail: 'success' }
      },
    }
    const output: string[] = []
    for (const method of ['log', 'error'] as const)
      vi.spyOn(console, method).mockImplementation(
        (...args: unknown[]) => void output.push(args.join(' ')),
      )
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await handleRunCommand(parseRunCommand({ card: '627', cwd: project }, ['discovery']), fs, {
      workflow,
    })
    const log = output.join('\n')
    expect(launches.sort(), log).toEqual(['21', '22'])
    expect(log).toMatch(/#21: done/)
    expect(log).toMatch(/#22: done/)
    expect(log).toMatch(/#23: not-applicable/)
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-fanout-703.integration', () => {
  const source = `version: 1
name: discovery-test
steps:
  discover: { kind: brainstorm }
  refine: { kind: generic, skill: my-skill, each: cards }
`
  const projects: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    projects.forEach(project => fs.rmSync(project, { recursive: true, force: true }))
    projects.length = 0
  })

  it.each(['failed', 'needs-decision'] as const)(
    '#703 AC-4/5: isolates %s, excludes epic and Ready cards, and skips done cards on rerun',
    async stopped => {
      const project = fs.mkdtempSync(join(tmpdir(), 'pair-fanout-'))
      projects.push(project)
      const write = (path: string, content: string) => {
        const target = join(project, path)
        fs.mkdirSync(join(target, '..'), { recursive: true })
        fs.writeFileSync(target, content)
      }
      write('.pair/adoption/tech/workflows/discovery-test.yaml', source)
      write('.claude/skills/pair-process-brainstorm/SKILL.md', '# brainstorm\n')
      write('.claude/skills/my-skill/SKILL.md', '# refine\n')
      const root = { files: fs, dir: join(project, '.pair/working/runs/discovery-test-627') }
      await start(root, { text: source, file: 'discovery-test.yaml' }, { card: '627' })
      await next(root)
      await record(root, 'discover', {
        status: 'ok',
        summary: 'discovered',
        cards: ['21', '22', '23', '24', '25'],
      })
      const launches: string[] = []
      let retry = false
      const cards = [
        { id: '21', status: 'Draft', labels: ['user story'] },
        { id: '22', status: 'Draft', labels: ['user story'] },
        { id: '23', status: 'Draft', labels: ['epic'] },
        { id: '24', status: 'Ready', labels: ['user story'] },
        { id: '25', status: 'Draft', labels: ['user story'] },
      ].map(card => ({
        ...card,
        title: card.id,
        body: '',
        boardState: card.status,
        closed: false,
        prerequisites: card.id === '25' ? ['22'] : [],
      }))
      const workflow: WorkflowHostDependencies = {
        engineAvailable: () => true,
        readCard: async () => ({ title: 'card' }),
        readSelection: async () => ({ cards }),
        prepareWorktree: async () => project,
        runIteration: async input => {
          const id = /- card: (\d+)/.exec(input.promptText)?.[1] ?? ''
          if (id === '25') {
            const state = JSON.parse(
              fs.readFileSync(join(project, '.pair/working/runs/discovery-test-22/state.json')),
            )
            expect(state.steps.refine.state).toBe('ok')
          }
          launches.push(id)
          const result =
            id === '21' && !retry
              ? { status: stopped, summary: 'stopped', reason: 'test-stop' }
              : { status: 'ok', summary: 'done' }
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result: `\`\`\`json\n${JSON.stringify(result)}\n\`\`\``,
          })
          return { outcome: 'success', detail: 'success' }
        },
      }
      const output: string[] = []
      vi.spyOn(console, 'log').mockImplementation(
        (...args: unknown[]) => void output.push(args.join(' ')),
      )
      vi.spyOn(console, 'error').mockImplementation(
        (...args: unknown[]) => void output.push(args.join(' ')),
      )
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const run = () =>
        handleRunCommand(parseRunCommand({ card: '627', cwd: project }, ['discovery-test']), fs, {
          workflow,
        })
      await run()
      expect(launches.sort(), output.join('\n')).toEqual(['21', '22', '25'])
      expect(output.join('\n')).toMatch(/#23: not-applicable/)
      expect(output.join('\n')).toMatch(/#24: not-applicable/)
      expect(fs.existsSync(join(project, '.pair/working/runs/discovery-test-21/state.json'))).toBe(
        true,
      )
      expect(fs.existsSync(join(project, '.pair/working/runs/discovery-test-22/state.json'))).toBe(
        true,
      )
      retry = true
      launches.length = 0
      await run()
      expect(launches).toEqual(['21'])
    },
  )

  it('#703 AC-4: runs included steps as one workflow per card with parallel scheduling', async () => {
    const project = fs.mkdtempSync(join(tmpdir(), 'pair-fanout-group-'))
    projects.push(project)
    const write = (path: string, content: string) => {
      const target = join(project, path)
      fs.mkdirSync(join(target, '..'), { recursive: true })
      fs.writeFileSync(target, content)
    }
    const rootSource = source.replace('skill: my-skill', 'uses: refinement')
    write('.pair/adoption/tech/workflows/discovery-test.yaml', rootSource)
    write(
      '.pair/adoption/tech/workflows/refinement.yaml',
      `version: 1
name: refinement
steps:
  first: { kind: generic, skill: my-skill }
  second: { kind: generic, skill: my-skill }
`,
    )
    write('.claude/skills/pair-process-brainstorm/SKILL.md', '# brainstorm\n')
    write('.claude/skills/my-skill/SKILL.md', '# refine\n')
    const root = { files: fs, dir: join(project, '.pair/working/runs/discovery-test-627') }
    const original = { text: rootSource, file: 'discovery-test.yaml' }
    const expansion = validate(original.text, original.file, {
      skillExists: name => name !== 'refinement',
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      resolveWorkflow: name =>
        name === 'refinement'
          ? {
              file: 'refinement.yaml',
              text: fs.readFileSync(join(project, '.pair/adoption/tech/workflows/refinement.yaml')),
            }
          : undefined,
    })
    expect(expansion.errors).toEqual([])
    await start(root, expandedWorkflowSource(expansion.workflow!, original), { card: '627' })
    await next(root)
    await record(root, 'discover', { status: 'ok', summary: 'discovered', cards: ['21', '22'] })
    const launches: string[] = []
    let release!: () => void
    const barrier = new Promise<void>(resolve => {
      release = resolve
    })
    let secondStarted!: () => void
    const both = new Promise<void>(resolve => {
      secondStarted = resolve
    })
    const workflow: WorkflowHostDependencies = {
      engineAvailable: () => true,
      readCard: async () => ({ title: 'card' }),
      readSelection: async () => ({
        cards: ['21', '22'].map(id => ({
          id,
          title: id,
          body: '',
          status: 'Draft',
          boardState: 'Draft',
          closed: false,
          labels: ['user story'],
          prerequisites: [],
        })),
      }),
      prepareWorktree: async () => project,
      runIteration: async input => {
        const id = /- card: (\d+)/.exec(input.promptText)?.[1] ?? ''
        if (id === '627') {
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result: '```json\n{"status":"ok","summary":"discovered","cards":["21","22"]}\n```',
          })
          return { outcome: 'success', detail: 'success' }
        }
        launches.push(id)
        if (launches.length === 2) secondStarted()
        if (launches.length <= 2) await barrier
        input.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: '```json\n{"status":"ok","summary":"done"}\n```',
        })
        return { outcome: 'success', detail: 'success' }
      },
    }
    const output: string[] = []
    vi.spyOn(console, 'log').mockImplementation(
      (...args: unknown[]) => void output.push(args.join(' ')),
    )
    vi.spyOn(console, 'error').mockImplementation(
      (...args: unknown[]) => void output.push(args.join(' ')),
    )
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const running = handleRunCommand(
      parseRunCommand({ card: '627', parallel: '2', cwd: project }, ['discovery-test']),
      fs,
      { workflow },
    )
    try {
      await Promise.race([
        both,
        new Promise<void>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  `second card did not start concurrently: ${launches.join(',')} ${output.join(' ')}`,
                ),
              ),
            3000,
          ),
        ),
      ])
    } finally {
      release()
    }
    await running
    expect(launches.filter(id => id === '21')).toHaveLength(2)
    expect(launches.filter(id => id === '22')).toHaveLength(2)
    for (const id of ['21', '22']) {
      const state = JSON.parse(
        fs.readFileSync(join(project, `.pair/working/runs/discovery-test-${id}/state.json`)),
      )
      expect(state.steps['refine/first'].state).toBe('ok')
      expect(state.steps['refine/second'].state).toBe('ok')
    }
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-gate-registry-cells.integration', () => {
  /**
   * #652 r0-4 — `pair run <workflow> --dry-run` checks `with.gates` against the keys of the Custom
   * Gate Registry as the registry writes them: a Key in inline code, or a row with an escaped pipe,
   * is still that key. Through the command's own entry point; a dry run launches nothing, and the
   * launcher here fails the test if it is ever called. The disk is real (a temp project).
   */

  const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    gates: [quality-gate]
  review:
    kind: review
`
  const registry = (header: string, row: string) =>
    `### Custom Gate Registry\n\n${header}\n| --- |\n${row}\n`
  const HEADER = '| Order | Key | Gate | Command |'

  let project: string
  let lines: string[]

  const write = (path: string, content: string) => {
    fs.mkdirSync(join(project, path, '..'), { recursive: true })
    fs.writeFileSync(join(project, path), content)
  }

  const dryRun = (wayOfWorking: string, quick = QUICK) => {
    write('.pair/adoption/tech/way-of-working.md', wayOfWorking)
    write('.pair/adoption/tech/workflows/quick.yaml', quick)
    const workflow: WorkflowHostDependencies = {
      runIteration: async () => {
        throw new Error('a dry run launched an agent')
      },
      readCard: async () => ({ title: 'A card' }),
      prepareWorktree: async ({ main, card }) => {
        const dir = join(main, 'worktrees', card)
        fs.mkdirSync(dir, { recursive: true })
        return dir
      },
      engineAvailable: () => true,
    }
    return handleRunCommand(
      parseRunCommand({ card: '627', cwd: project, dryRun: true }, ['quick']),
      fs,
      { workflow },
    )
  }

  beforeEach(() => {
    project = fs.mkdtempSync(join(tmpdir(), 'pair-workflow-registry-'))
    lines = []
    for (const skill of ['pair-process-implement', 'pair-process-review'])
      write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
    const keep = (...args: unknown[]) => void lines.push(args.join(' '))
    vi.spyOn(console, 'log').mockImplementation(keep)
    vi.spyOn(console, 'error').mockImplementation(keep)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(project, { recursive: true, force: true })
  })

  describe('pair run quick --dry-run: the registry cells as Markdown writes them (r0-4)', () => {
    it.each([
      [
        'i3 a key written as inline code',
        registry(HEADER, '| 1 | `quality-gate` | Quality Gate | `pnpm quality-gate` |'),
      ],
      [
        'i4 an escaped pipe in a cell before the Key column',
        registry(
          '| Gate | Key | Command |',
          '| Build \\| test | quality-gate | `pnpm quality-gate` |',
        ),
      ],
    ])('%s is a known gate key: the workflow is valid', async (_name, wayOfWorking) => {
      expect(await dryRun(wayOfWorking)).toBe(0)

      expect(lines).toContain('  Dry run: the workflow is valid; nothing was launched.')
      expect(lines.filter(line => line.includes('unknown gate key'))).toEqual([])
    })

    it('i5 refusing another key names the registry key without its backticks', async () => {
      const wayOfWorking = registry(
        HEADER,
        '| 1 | `quality-gate` | Quality Gate | `pnpm quality-gate` |',
      )

      expect(await dryRun(wayOfWorking, QUICK.replace('[quality-gate]', '[e2e]'))).toBe(1)

      expect(lines.filter(line => line.includes('unknown gate key')).join('\n')).toMatch(
        /unknown gate key 'e2e' — fix: use one of quality-gate$/,
      )
    })

    it('c7 a plain key is a known gate key', async () => {
      const wayOfWorking = registry(
        HEADER,
        '| 1 | quality-gate | Quality Gate | `pnpm quality-gate` |',
      )

      expect(await dryRun(wayOfWorking)).toBe(0)

      expect(lines).toContain('  Dry run: the workflow is valid; nothing was launched.')
    })
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-parallel-705.integration', () => {
  /** #705 AC-1/AC-3: `pair run` launches two independent reviewers together and records both. */

  const HEAD = 'a'.repeat(40)
  const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
  const IMPLEMENTED = fenced({
    status: 'ok',
    summary: 'PR opened',
    branch: 'feature/US-627-x',
    pr: 12,
    head: HEAD,
  })
  const APPROVED = fenced({
    status: 'ok',
    summary: 'reviewed',
    verdict: 'approved',
    reviewedHead: HEAD,
    reportPath: '.pair/working/reviews/12/report.md',
    findings: [],
  })
  const WORKFLOW = `version: 1
name: fan
steps:
  implement:
    kind: implement
  review-a:
    kind: review
    needs: [implement]
  review-b:
    kind: review
    needs: [implement]
`

  let project: string

  const write = (path: string, content: string) => {
    fs.mkdirSync(join(project, path, '..'), { recursive: true })
    fs.writeFileSync(join(project, path), content)
  }

  beforeEach(() => {
    project = fs.mkdtempSync(join(tmpdir(), 'pair-workflow-parallel-'))
    for (const skill of ['pair-process-implement', 'pair-process-review'])
      write(`worktrees/627/.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
    write('.pair/adoption/tech/workflows/fan.yaml', WORKFLOW)
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('launches both reviewers before either answers, then ends done', async () => {
    let reviewing = 0
    let peak = 0
    const workflow: WorkflowHostDependencies = {
      runIteration: async input => {
        const review = input.promptText.startsWith('/pair-process-review')
        if (review) {
          peak = Math.max(peak, ++reviewing)
          await new Promise(done => setTimeout(done, 20))
          reviewing--
        }
        input.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: review ? APPROVED : IMPLEMENTED,
        })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
      readCard: async () => ({ title: 'A card' }),
      readResultFacts: async () => ({ head: HEAD }),
      prepareWorktree: async ({ main, card }) => join(main, 'worktrees', card),
      engineAvailable: () => true,
    }

    const code = await handleRunCommand(
      parseRunCommand({ card: '627', cwd: project }, ['fan']),
      fs,
      {
        workflow,
      },
    )

    const state = JSON.parse(
      fs.readFileSync(join(project, '.pair/working/runs/fan-627/state.json')),
    )
    expect(code).toBe(0)
    expect(peak).toBe(2)
    expect(state.steps['review-a'].state).toBe('ok')
    expect(state.steps['review-b'].state).toBe('ok')
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd.
})

describe('workflow-review-blocking.integration', () => {
  /**
   * #652 r0-1 — design §3 and workflow-quick.md "How it ends": a `review` with a blocking finding
   * ends the run failed, exit 1 — also when the agent answers `ok`. Through the command's own entry
   * point, with a fake launcher: no real agent, tracker or git. The disk is real (a temp project).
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
  const review = (findings: unknown[], verdict: string) =>
    fenced({
      status: 'ok',
      summary: 'reviewed',
      verdict,
      reviewedHead: HEAD,
      reportPath: '.pair/working/reviews/12/report.md',
      findings,
    })
  const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
  review:
    kind: review
`

  let project: string
  let lines: string[]

  const write = (path: string, content: string) => {
    fs.mkdirSync(join(project, path, '..'), { recursive: true })
    fs.writeFileSync(join(project, path), content)
  }

  const run = (reviewed: string) => {
    const workflow: WorkflowHostDependencies = {
      runIteration: async input => {
        const result = input.promptText.startsWith('/pair-process-review') ? reviewed : IMPLEMENTED
        input.onEvent?.({ type: 'result', subtype: 'success', result })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
      readCard: async () => ({ title: 'A card' }),
      readResultFacts: async () => ({ head: HEAD }),
      prepareWorktree: async ({ main, card }) => join(main, 'worktrees', card),
      engineAvailable: () => true,
    }
    return handleRunCommand(parseRunCommand({ card: '627', cwd: project }, ['quick']), fs, {
      workflow,
    })
  }

  const reviewState = () =>
    (
      JSON.parse(fs.readFileSync(join(project, '.pair/working/runs/quick-627/state.json'))) as {
        steps: Record<string, { state: string }>
      }
    ).steps['review']?.state

  beforeEach(() => {
    project = fs.mkdtempSync(join(tmpdir(), 'pair-workflow-review-'))
    lines = []
    for (const skill of ['pair-process-implement', 'pair-process-review'])
      write(`worktrees/627/.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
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

  describe('pair run quick: the review answers ok (r0-1, design §3)', () => {
    it('with a blocking finding: exit 1, the review step is not ok, the run is not reported done', async () => {
      const blocking = {
        id: 'F1',
        severity: 'Critical',
        title: 'data loss',
        blocking: true,
        origin: 'new',
      }

      expect(await run(review([blocking], 'changes-requested'))).toBe(1)

      expect(reviewState()).toBe('failed')
      expect(lines).not.toContain('  Run: done — every step is ok.')
    })

    it('with non-blocking findings only: exit 0, every step ok', async () => {
      const note = { id: 'F2', severity: 'Minor', title: 'a typo', blocking: false, origin: 'new' }

      expect(await run(review([note], 'approved'))).toBe(0)

      expect(reviewState()).toBe('ok')
      expect(lines).toContain('  Run: done — every step is ok.')
    })
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-quick-shipped.integration', () => {
  /**
   * #652 r0-2 — what pair ships agrees with what its page says about it.
   *
   * workflow-quick.md line 3: "It ships with pair and needs no configuration." While either copy of
   * the page (dataset source, generated mirror) says so, the shipped `quick.yaml` is valid against
   * the Custom Gate Registry of the shipped `way-of-working.md` template — the files a fresh install
   * has. The files read here are the shipped ones, never a twin.
   */

  const REPO = join(__dirname, '../../../../..')
  const DATASET = join(REPO, 'packages/knowledge-hub/dataset')
  const WAY_OF_WORKING = '.pair/adoption/tech/way-of-working.md'
  const QUICK = '.pair/adoption/tech/workflows/quick.yaml'
  const PAGE = '.pair/knowledge/guidelines/collaboration/automation/workflow-quick.md'

  const shipped = (path: string) => fs.readFileSync(join(DATASET, path))

  /** The page, in either copy, still says the workflow needs no configuration. */
  const claimsNoConfiguration = () =>
    [join(DATASET, PAGE), join(REPO, PAGE)].some(page =>
      /needs\s+no\s+configuration/i.test(fs.readFileSync(page)),
    )

  let project: string
  let lines: string[]

  const write = (path: string, content: string) => {
    fs.mkdirSync(join(project, path, '..'), { recursive: true })
    fs.writeFileSync(join(project, path), content)
  }

  beforeEach(() => {
    project = fs.mkdtempSync(join(tmpdir(), 'pair-workflow-quick-shipped-'))
    lines = []
    const keep = (...args: unknown[]) => void lines.push(args.join(' '))
    vi.spyOn(console, 'log').mockImplementation(keep)
    vi.spyOn(console, 'error').mockImplementation(keep)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(project, { recursive: true, force: true })
  })

  describe('the shipped quick workflow on the shipped adoption template (r0-2)', () => {
    it('w1 is valid against the template gate registry while its page says it needs no configuration', () => {
      const checked = validate(shipped(QUICK), QUICK, {
        skillExists: () => true,
        gateKeys: Object.keys(readGateRegistry(shipped(WAY_OF_WORKING))),
        gateTargets: Object.keys(readGateTargets(shipped(WAY_OF_WORKING))),
        launchInputs: ['card'],
        isSafeText: isSafePromptText,
      })

      expect(claimsNoConfiguration() ? checked.errors : []).toEqual([])
    })

    it('w2 passes pair run quick --dry-run on a fresh install while its page says it needs no configuration', async () => {
      write(WAY_OF_WORKING, shipped(WAY_OF_WORKING))
      write(QUICK, shipped(QUICK))
      for (const skill of ['pair-process-implement', 'pair-process-review', 'pair-process-fix'])
        write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
      const workflow: WorkflowHostDependencies = {
        runIteration: async () => {
          throw new Error('a dry run launched an agent')
        },
        readCard: async () => ({ title: 'A card' }),
        prepareWorktree: async ({ main, card }) => join(main, 'worktrees', card),
        engineAvailable: () => true,
      }

      const code = await handleRunCommand(
        parseRunCommand({ card: '1', cwd: project, dryRun: true }, ['quick']),
        fs,
        { workflow },
      )

      const refusals = lines.filter(line => /unknown gate key|Refused/.test(line))
      expect(claimsNoConfiguration() ? { code, refusals } : { code: 0, refusals: [] }).toEqual({
        code: 0,
        refusals: [],
      })
    })
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).
})

describe('workflow-validate.integration', () => {
  const project = '/validation-project'
  const workflow = `version: 1
name: validation
steps:
  build: { kind: implement, on-failed: continue }
  retry: { kind: implement, when: { output: build.status, is: [failed] } }
`
  const warned = workflow.replace('[failed]', '[exhausted]')
  const invalid = workflow.replace('build.status', 'missing.status')
  const clean = workflow
    .replace('name: validation', 'name: clean')
    .replace(
      'on-failed: continue',
      'on-failed: continue, escalate: { blocked: stop, needs-decision: stop }',
    )
    .replace(
      'kind: implement, when:',
      'kind: implement, escalate: { failed: stop, blocked: stop, needs-decision: stop }, when:',
    )
  const commented = `version: 1
name: commented
steps:
  build:
    kind: implement
    escalate: { needs-decision: { do: stop, comment: 'Please decide: {reason}' } }
`

  describe('pair workflow validate (#728 AC-15, AC-16)', () => {
    let fs: InMemoryFileSystemService
    let lines: string[]
    let previousExitCode: typeof process.exitCode

    beforeEach(() => {
      fs = new InMemoryFileSystemService(
        {
          [`${project}/.claude/skills/pair-process-implement/SKILL.md`]: '# Implement',
          [`${project}/.pair/adoption/tech/workflows/validation.yaml`]: warned,
          [`${project}/clean.yaml`]: clean,
          [`${project}/invalid.yaml`]: invalid.replace('name: validation', 'name: invalid'),
          [`${project}/commented.yaml`]: commented,
        },
        project,
        project,
      )
      previousExitCode = process.exitCode
      process.exitCode = undefined
      lines = []
      const capture = (...args: unknown[]) => void lines.push(args.join(' '))
      vi.spyOn(console, 'log').mockImplementation(capture)
      vi.spyOn(console, 'warn').mockImplementation(capture)
      vi.spyOn(console, 'error').mockImplementation(capture)
    })

    afterEach(() => {
      process.exitCode = previousExitCode
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
    })

    const validate = (name: string) =>
      runCli(['node', 'pair-cli', 'workflow', 'validate', name], {
        fs,
        httpClient: new MockHttpClientService(),
      })

    it('reports a warning for an adopted workflow name without failing or writing run files', async () => {
      const writes = [
        vi.spyOn(fs, 'writeFile'),
        vi.spyOn(fs, 'writeFileSync'),
        vi.spyOn(fs, 'mkdirSync'),
      ]

      await validate('validation')

      expect(process.exitCode ?? 0).toBe(0)
      expect(lines.join('\n')).toMatch(/warning:.*validation\.yaml:5.*exhausted/i)
      expect(lines.join('\n')).toMatch(/warning:.*validation\.yaml:4.*'blocked' is unhandled/i)
      for (const write of writes) expect(write).not.toHaveBeenCalled()
    })

    it('validates a relative file without a card or engine configuration', async () => {
      await validate('./clean.yaml')

      expect(process.exitCode ?? 0).toBe(0)
      expect(lines.join('\n')).toMatch(/\bvalid\b/i)
      expect(lines.join('\n')).not.toMatch(/warning:/i)
    })

    it('R764-07 (#674 AC-2/5): validates with the configured Codex runner and its literal arguments', async () => {
      const root = '/runner-validation'
      // Engine inventory boundary: only the configured runner (its literal arguments) reports `runner-skill`.
      inventory.mockImplementation((_cwd, bin, args) =>
        bin === process.execPath && args.includes('custom profile')
          ? { result: { data: [{ skills: [{ name: 'runner-skill', enabled: true }] }] } }
          : undefined,
      )
      fs = new InMemoryFileSystemService(
        {
          [join(root, 'pair.config.json')]: JSON.stringify({
            run: {
              defaults: { engine: 'codex' },
              agents: {
                codex: { command: process.execPath, args: ['runner.cjs', 'custom profile'] },
              },
            },
          }),
          ...Object.fromEntries(
            ['runner-skill', 'default-skill'].map(skill => [
              join(root, `${skill}.yaml`),
              `version: 1\nname: ${skill}\nsteps:\n  build: { kind: generic, skill: ${skill} }\n`,
            ]),
          ),
        },
        root,
        root,
      )

      await validate('./runner-skill.yaml')
      expect(process.exitCode ?? 0, lines.join('\n')).toBe(0)
      await validate('./default-skill.yaml')
      expect(process.exitCode).toBe(1)
      expect(lines.join('\n')).toContain(
        "steps.build.skill: skill 'default-skill' is not installed",
      )
    })

    it.each([
      { args: [], available: true },
      { args: ['--setting-sources', 'user'], available: true },
      { args: ['--setting-sources', 'project'], available: false },
      {
        args: ['--settings', '{"enabledPlugins":{"example@market":false}}'],
        available: false,
      },
      { args: ['--settings=./runner-settings.json'], available: false },
    ])(
      'R764-07/R764-12 (#674 AC-2/3/5): applies Claude settings to a renamed installed plugin skill for $args',
      async ({ args, available }) => {
        const config = join(project, 'claude-config')
        const plugin = join(config, 'plugins/cache/market/example/1.0.0')
        vi.stubEnv('CLAUDE_CONFIG_DIR', config)
        const settings = (enabled: boolean) =>
          JSON.stringify({ enabledPlugins: { 'example@market': enabled } })
        fs.writeFileSync(
          join(project, 'pair.config.json'),
          JSON.stringify({
            run: { defaults: { engine: 'claude' }, agents: { claude: { args } } },
          }),
        )
        fs.writeFileSync(join(config, 'settings.json'), settings(true))
        fs.writeFileSync(join(project, 'runner-settings.json'), settings(false))
        fs.writeFileSync(
          join(config, 'plugins/installed_plugins.json'),
          JSON.stringify({
            version: 2,
            plugins: {
              'example@market': [{ scope: 'user', installPath: plugin, version: '1.0.0' }],
            },
          }),
        )
        fs.writeFileSync(
          join(plugin, 'skills/review-folder/SKILL.md'),
          '---\nname: inspect\ndescription: Inspect\n---\n',
        )
        fs.writeFileSync(
          join(project, 'plugin.yaml'),
          'version: 1\nname: plugin\nsteps:\n  draft: { kind: generic, skill: example:inspect }\n',
        )

        await validate('./plugin.yaml')

        expect(process.exitCode ?? 0, lines.join('\n')).toBe(available ? 0 : 1)
        if (!available) {
          expect(lines.join('\n')).toContain(
            "steps.draft.skill: skill 'example:inspect' is not installed",
          )
        }
      },
    )

    it.each([
      ['review-renamed', true],
      ['review-folder', true],
      ['missing-skill', false],
    ])(
      'R764-12 (#674 AC-3/5): validates the Claude project skill name %s',
      async (skill, available) => {
        fs.writeFileSync(
          join(project, 'pair.config.json'),
          JSON.stringify({ run: { defaults: { engine: 'claude' } } }),
        )
        fs.writeFileSync(
          join(project, '.claude/skills/review-folder/SKILL.md'),
          '---\nname: review-renamed\ndescription: Review changes\n---\n',
        )
        fs.writeFileSync(
          join(project, 'review.yaml'),
          `version: 1\nname: review\nsteps:\n  draft: { kind: generic, skill: ${skill} }\n`,
        )

        await validate('./review.yaml')

        expect(process.exitCode ?? 0, lines.join('\n')).toBe(available ? 0 : 1)
      },
    )

    it.each([
      ['directory', './fixtures/local-tools', [], [true, true, true, false, false]],
      ['collection', './fixtures', [], [true, true, true, false, false]],
      ['ZIP', './local-tools.zip', [], [true, true, true, false, false]],
      ['wrapped ZIP', './wrapped.zip', [], [true, true, true, false, false]],
      [
        'additional directories',
        './fixtures/local-tools',
        ['--add-dir', '../extra-skills', '/other-skills'],
        [true, true, true, true, true],
      ],
      [
        'bare',
        './fixtures/local-tools',
        ['--bare', '--add-dir=../extra-skills', '--add-dir', '/other-skills'],
        [true, false, false, true, true],
      ],
      [
        'user settings only',
        './fixtures/local-tools',
        ['--add-dir', '../extra-skills', '--setting-sources', 'user'],
        [true, false, true, false, false],
      ],
      [
        'project settings only',
        './fixtures/local-tools',
        [
          '--setting-sources=user',
          '--setting-sources=project, local',
          '--add-dir',
          '../extra-skills',
        ],
        [true, true, false, true, false],
      ],
      [
        'safe mode',
        './fixtures/local-tools',
        ['--add-dir', '../extra-skills', '--safe-mode'],
        [false, false, false, false, false],
      ],
      [
        'slash commands disabled',
        './fixtures/local-tools',
        ['--disable-slash-commands'],
        [false, false, false, false, false],
      ],
    ] as const)(
      'R764-07/R764-12/R764-13 (#674 AC-2/3/5): validates the Claude %s inventory',
      async (_mode, source, flags, expected) => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', join(project, 'claude-config'))
        vi.stubEnv('CLAUDE_CODE_SIMPLE', '0')
        vi.stubEnv('CLAUDE_CODE_SAFE_MODE', '0')
        const plugin = './fixtures/local-tools'
        const manifest = JSON.stringify({
          name: 'runner-tools',
          skills: ['./extra-skills/', './standalone-folder', './unnamed/'],
        })
        const inspect = '---\nname: inspect\ndescription: Inspect a fixture\n---\n'
        const renamedPluginSkills = {
          'skills/default-folder/SKILL.md': inspect.replace(
            'name: inspect',
            'name: default-renamed',
          ),
          'extra-skills/plugin-folder/SKILL.md': inspect.replace(
            'name: inspect',
            'name: plugin-renamed',
          ),
          'standalone-folder/SKILL.md': inspect.replace(
            'name: inspect',
            'name: standalone-renamed',
          ),
          'standalone-folder/example/SKILL.md': inspect.replace(
            'name: inspect',
            'name: example-renamed',
          ),
          'unnamed/SKILL.md': '---\ndescription: Direct skill with a default name\n---\n',
        }
        fs = new InMemoryFileSystemService(
          {
            [join(project, 'pair.config.json')]: JSON.stringify({
              run: {
                defaults: { engine: 'claude' },
                agents: { claude: { args: ['--plugin-dir', source, ...flags] } },
              },
            }),
            [join(project, plugin, '.claude-plugin/plugin.json')]: manifest,
            [join(project, plugin, 'extra-skills/inspect/SKILL.md')]: inspect,
            ...Object.fromEntries(
              Object.entries(renamedPluginSkills).map(([path, content]) => [
                join(project, plugin, path),
                content,
              ]),
            ),
            [join(project, '.claude/skills/project-control/SKILL.md')]:
              '---\nname: project-control\ndescription: Project control\n---\n',
            [join(project, 'claude-config/skills/user-control/SKILL.md')]:
              '---\nname: user-control\ndescription: User control\n---\n',
            [join(project, 'claude-config/skills/user-folder/SKILL.md')]:
              '---\nname: user-renamed\ndescription: Renamed user skill\n---\n',
            '/extra-skills/.claude/skills/relative-skill/SKILL.md':
              '---\nname: relative-skill\ndescription: Skill in a relative directory\n---\n',
            '/other-skills/.claude/skills/absolute-skill/SKILL.md':
              '---\nname: absolute-skill\ndescription: Skill in an absolute directory\n---\n',
          },
          project,
          project,
        )

        if (source.endsWith('.zip')) {
          const archive = new AdmZip()
          const prefix = source === './wrapped.zip' ? 'local-tools/' : ''
          archive.addFile(`${prefix}.claude-plugin/plugin.json`, Buffer.from(manifest))
          archive.addFile(`${prefix}extra-skills/inspect/SKILL.md`, Buffer.from(inspect))
          for (const [path, content] of Object.entries(renamedPluginSkills)) {
            archive.addFile(`${prefix}${path}`, Buffer.from(content))
          }
          await fs.writeFileBinary(join(project, source), archive.toBuffer())
        }

        const cases = [
          ['runner-tools:inspect', expected[0]],
          ['runner-tools:default-renamed', expected[0]],
          ['runner-tools:plugin-renamed', expected[0]],
          ['runner-tools:standalone-renamed', expected[0]],
          ['runner-tools:unnamed', expected[0]],
          ['runner-tools:standalone-folder', false],
          ['runner-tools:example-renamed', false],
          ['runner-tools:example', false],
          ['project-control', expected[1]],
          ['user-control', expected[2]],
          ['user-renamed', expected[2]],
          ['relative-skill', expected[3]],
          ['absolute-skill', expected[4]],
          ['runner-tools:absent', false],
          ['local-tools:inspect', false],
          ['plugin-renamed', false],
        ] as const
        const steps = cases.map(
          ([skill], index) => `  skill-${index}: { kind: generic, skill: ${skill} }`,
        )
        fs.writeFileSync(
          join(project, 'plugin.yaml'),
          `version: 1\nname: plugin\nsteps:\n${steps.join('\n')}\n`,
        )
        await validate('./plugin.yaml')
        expect(process.exitCode).toBe(1)
        const errors = lines.join('\n')
        expect(
          cases.map(
            ([skill], index) =>
              !errors.includes(`steps.skill-${index}.skill: skill '${skill}' is not installed`),
          ),
        ).toEqual(cases.map(([, installed]) => installed))
      },
    )

    it('rejects an invalid file and reports its location and missing status producer', async () => {
      await validate('./invalid.yaml')

      expect(process.exitCode).toBe(1)
      expect(lines.join('\n')).toMatch(
        /invalid\.yaml:5.*missing.*earlier step|invalid\.yaml:5.*missing.*step before/i,
      )
    })

    it('warns on a card comment when the installed host is absent (#728 AC-8)', async () => {
      await validate('./commented.yaml')

      expect(process.exitCode ?? 0).toBe(0)
      expect(lines.join('\n')).toMatch(
        /warning:.*commented\.yaml:6.*does not support card comments/i,
      )
    })

    it('recognizes a GitHub card-comment host without a GitHub executable (#728 AC-8)', async () => {
      const hosted = disk.mkdtempSync(join(tmpdir(), 'pair-comment-validation-'))
      const skills = join(hosted, '.claude', 'skills')
      const cycle = '../../../../../.claude/skills/pair-capability-workflow'
      try {
        disk.mkdirSync(join(skills, 'pair-process-implement'), { recursive: true })
        disk.writeFileSync(join(skills, 'pair-process-implement', 'SKILL.md'), '# Implement')
        disk.symlinkSync(join(__dirname, cycle), join(skills, 'pair-capability-workflow'))
        disk.writeFileSync(join(hosted, 'commented.yaml'), commented)
        vi.stubEnv('PAIR_GH_BIN', join(hosted, 'no-github-executable'))

        await runCli(['node', 'pair-cli', 'workflow', 'validate', './commented.yaml'], {
          fs: { ...disk, currentWorkingDirectory: () => hosted },
          httpClient: new MockHttpClientService(),
        })

        expect(process.exitCode ?? 0).toBe(0)
        expect(lines.join('\n')).toMatch(/valid workflow:.*commented\.yaml/i)
        expect(lines.join('\n')).not.toMatch(/does not support card comments/i)
      } finally {
        disk.rmSync(hosted, { recursive: true, force: true })
      }
    })
  })

  // The test cwd is an in-memory path with no git repository: the lookup falls back to cwd (own cases in main-checkout.test.ts).

  // The engine inventory is a real stdio exchange with the engine binary (skill-probe.integration.test.ts covers it).
})

describe('workflow-refinement.integration', () => {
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
        if (text !== undefined)
          input.onEvent?.({ type: 'result', subtype: 'success', result: text })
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
            parseRunCommand({ cwd: project, card: '9', config: 'yellow', restart: true }, [
              'quick',
            ]),
            fs,
            deps(parked, { readSelection }),
          )
        write('.pair/adoption/tech/workflows/quick.yaml', workflow('Ready, Done'))
        closed = true
        launched = []
        readMerged.mockClear()
        await handleRunCommand(
          parseRunCommand({ cwd: project, ...scope, restart: inherited ? restart : true }, [
            'quick',
          ]),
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
        parseRunCommand({ cwd: project, card: '9', config: 'yellow', reconfigure: true }, [
          'quick',
        ]),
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
        const retry = parseRunCommand({ cwd: project, verbose: true, root: '1', restart }, [
          'quick',
        ])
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
      const command = parseRunCommand(
        { cwd: project, root: '100', parallel: '3', dryRun: true },
        [],
      )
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
      [
        'an unconfirmed Ready write saved by an older version (R744-01)',
        'legacy',
        false,
        undefined,
      ],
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

  it.each([true, false])(
    'R744-09: a minimal board uses the DoR (design flag: %s)',
    async design => {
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
    },
  )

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
        STORY_BEFORE_TASKS +
        '\n**Labels**: risk:green\n\n## Acceptance Criteria\n\n## Assumptions\n'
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
        text = text.replace(
          '  classify:',
          '  check: { kind: generic, skill: my-skill }\n  classify:',
        )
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

  // Gate commands (`true`/`false`) run through the host-process boundary, faked; every other host command stays real until its cases move to the integration lane.
})
