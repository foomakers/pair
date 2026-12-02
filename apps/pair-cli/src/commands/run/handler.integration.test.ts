import { expect, it, vi, afterEach, beforeEach, describe } from 'vitest'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { fileSystemService as fs } from '@pair/content-ops'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import { parse } from 'yaml'
import { createHash } from 'crypto'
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

vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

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
