import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { basename, join } from 'path'
import {
  hashOf,
  start,
  type RunStateFile,
  type RunTelemetry,
  type StepTelemetry,
} from '@pair/workflows'
import { fileSystemService as disk } from '@pair/content-ops'
import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import deliveryDefinition from '../../../../../.pair/adoption/tech/workflows/delivery.yaml?raw'
import quickDefinition from '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/workflows/quick.yaml?raw'
import portableQuick from '../../../../../packages/knowledge-hub/dataset/.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml?raw'
import piSuccess from './__fixtures__/pi-success.jsonl?raw'
import openCodeSuccess from './__fixtures__/opencode-success.jsonl?raw'
import openCodeIntermediate from './__fixtures__/opencode-intermediate-steps.jsonl?raw'
import baseConfig from '../../../config.json'
import { acquireRunLock } from './run-lock'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import { buildEngineArgs, spawnIteration, type SpawnIterationInput } from './spawn'
import { runHostProcess } from './host-process'
import type { WorkflowHostDependencies } from './workflow-host'

/**
 * US-652 — `pair run <workflow> --card <id>`, through the command's own entry point, with a fake
 * launcher, fake skills, and in-memory project files.
 */

vi.mock('#config/kb-resolver', () => ({
  getKnowledgeHubDatasetPath: () => '/kb/dataset',
}))
vi.mock('./run-lock', () => ({ acquireRunLock: vi.fn() }))
vi.mock('./host-process', () => ({ runHostProcess: vi.fn() }))
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

const hostProcess = vi.mocked(runHostProcess)
const success = (stdout = '') => ({ status: 0, stdout, stderr: '' })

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
type FakeSkill = (input: SpawnIterationInput) => string | undefined
type Launched = Pick<SpawnIterationInput, 'promptText' | 'cwd' | 'autonomyArgs'>

const project = '/project'
let fs: InMemoryFileSystemService
const release = vi.fn()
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
      if (input.promptText.startsWith('Evaluate the workflow condition from the supplied data.')) {
        input.onEvent?.({
          type: 'result',
          subtype: 'success',
          result: fenced({ status: 'ok', summary: 'false' }),
        })
        return { outcome: 'success', detail: 'condition did not match' }
      }
      launched.push({
        promptText: input.promptText,
        cwd: input.cwd,
        autonomyArgs: input.autonomyArgs,
      })
      const text = (skills[skillOf(input.promptText)] as FakeSkill)(input)
      if (text !== undefined) input.onEvent?.({ type: 'result', subtype: 'success', result: text })
      return text === undefined
        ? { outcome: 'failed', detail: 'timed out (idle): no engine event for 1800s' }
        : { outcome: 'success', detail: 'terminal event: success' }
    },
    readCard: async () => ({ title: 'A card' }),
    readResultFacts: async () => ({ head: HEAD, pr: { labels: ['risk:green'] } }),
    prepareWorktree: async ({ main, card }) => {
      const dir = join(main, 'worktrees', card)
      fs.mkdirSync(dir, { recursive: true })
      for (const directory of ['.claude', '.agents'])
        fs.cpSync(join(main, directory), join(dir, directory), { recursive: true })
      return dir
    },
    engineAvailable: () => true,
    ...over,
  }
  return {
    workflow,
    acquireLock: () => ({
      kind: 'acquired' as const,
      lock: { path: '/card-lock', release: vi.fn() },
    }),
  }
}

const OK = {
  'pair-process-implement': () => IMPLEMENTED,
  'pair-process-review': () => REVIEWED,
  'pair-capability-classify': () => fenced({ status: 'ok', summary: 'Classified', tier: 'green' }),
}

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
  fs = new InMemoryFileSystemService(
    {
      '/project/config.json': JSON.stringify(baseConfig),
      '/kb/dataset/.pair/adoption/tech/workflows/quick.yaml': quickDefinition as string,
      '/kb/dataset/.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml':
        portableQuick as string,
    },
    project,
    project,
  )
  release.mockReset()
  vi.mocked(acquireRunLock).mockReset().mockReturnValue({ kind: 'acquired', release })
  lines = []
  launched = []
  hostProcess.mockReset().mockResolvedValue(success())
  for (const skill of [
    'pair-process-implement',
    'pair-process-review',
    'pair-process-fix',
    'pair-capability-classify',
    'my-skill',
  ])
    for (const directory of ['.claude/skills', '.agents/skills'])
      write(`${directory}/${skill}/SKILL.md`, `---\nname: ${skill}\n---\n`)
  write('.pair/adoption/tech/way-of-working.md', REGISTRY)
  write('.pair/adoption/tech/workflows/quick.yaml', QUICK)
  const keep = (...args: unknown[]) => void lines.push(args.join(' '))
  vi.spyOn(console, 'log').mockImplementation(keep)
  vi.spyOn(console, 'error').mockImplementation(keep)
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#737 T-4 supervisor host recovery (AC-7)', () => {
  const setup = (enabled = true) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
${enabled ? 'supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }\n' : ''}steps:
  implement: { kind: implement, escalate: { blocked: stop } }
`,
    )
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      `version: 1
name: supervisor
steps:
  intervene: { kind: generic, skill: my-skill, prompt: "inspect the blocked worktree" }
`,
    )
  }
  const blocked = fenced({ status: 'blocked', summary: 'dirty worktree', reason: 'dirty' })

  it('runs the supervisor workflow through its later step before escalating (#737 AC-2, AC-7)', async () => {
    setup()
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      `version: 1\nname: supervisor\nsteps:\n  inspect: { kind: generic, skill: my-skill, prompt: inspect }\n  repair: { kind: generic, skill: repair-skill, prompt: repair }\n`,
    )
    write('.claude/skills/repair-skill/SKILL.md', '# repair-skill\n')
    const calls: SpawnIterationInput[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (input.promptText.includes('repair-skill')) await callRetry(input, 'claude')
          else if (input.promptText.includes('my-skill'))
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced({ status: 'ok', summary: 'inspected' }),
            })
          else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls.some(input => input.promptText.includes('repair-skill'))).toBe(true)
    expect(states()['implement']).toBe('ok')
  })

  it('honors supervisor workflow output conditions (#737 AC-2)', async () => {
    setup()
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      `version: 1
name: supervisor
steps:
  inspect: { kind: generic, skill: my-skill }
  conditional: { kind: generic, skill: conditional-skill, when: { output: inspect.status, is: [failed] } }
  repair: { kind: generic, skill: repair-skill }
`,
    )
    for (const skill of ['conditional-skill', 'repair-skill'])
      write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
    const calls: SpawnIterationInput[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (input.promptText.includes('repair-skill')) await callRetry(input, 'claude')
          else if (input.promptText.includes('my-skill'))
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced({ status: 'ok', summary: 'inspected' }),
            })
          else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls.some(input => input.promptText.includes('conditional-skill'))).toBe(false)
    expect(calls.some(input => input.promptText.includes('repair-skill'))).toBe(true)
    expect(states()['implement']).toBe('ok')
  })

  it('stops the supervisor workflow on a blocked step before recovery (#737 AC-7)', async () => {
    setup()
    write(
      '.pair/adoption/tech/configurations/supervised.yaml',
      'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { retries: 0 }\n',
    )
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      'version: 1\nname: supervisor\nsteps:\n  inspect: { kind: generic, skill: my-skill }\n  repair: { kind: generic, skill: repair-skill }\n',
    )
    write('.claude/skills/repair-skill/SKILL.md', '# repair-skill\n')
    const calls: SpawnIterationInput[] = []
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          calls.push(input)
          input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]?.promptText).toContain('my-skill')
    expect(states()['implement']).toBe('blocked')
  })

  it('uses frozen supervisor engine and retries after configuration changes on resume (#672 AC-7)', async () => {
    setup()
    const file = '.pair/adoption/tech/configurations/supervised.yaml'
    const original =
      'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { engine: codex, retries: 0 }\n'
    const text = fs.readFileSync(join(project, '.pair/adoption/tech/workflows/quick.yaml'))
    write(file, original)
    await start(
      { files: fs, dir: runDir() },
      { text, file: 'quick.yaml' },
      {
        card: '627',
        configuration: { text: original },
      },
    )
    write(file, original.replace('engine: codex, retries: 0', 'engine: claude, retries: 2'))
    const calls: SpawnIterationInput[] = []
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]?.engine.id).toBe('codex')
    expect(states()['implement']).toBe('blocked')
  })

  it('retries a supervisor workflow step process fault within the same intervention (#737 AC-2)', async () => {
    setup()
    write(
      '.pair/adoption/tech/configurations/supervised.yaml',
      'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { retries: 0 }\n',
    )
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      'version: 1\nname: supervisor\nsteps:\n  inspect: { kind: generic, skill: my-skill, retries: 1 }\n  repair: { kind: generic, skill: repair-skill }\n',
    )
    write('.claude/skills/repair-skill/SKILL.md', '# repair-skill\n')
    const calls: SpawnIterationInput[] = []
    let inspections = 0
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (input.promptText.includes('my-skill')) {
            if (++inspections === 1) return { outcome: 'failed', detail: 'timed out' }
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced({ status: 'ok', summary: 'inspected' }),
            })
          } else if (input.promptText.includes('repair-skill')) await callRetry(input, 'claude')
          else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(inspections).toBe(2)
    expect(calls.some(input => input.promptText.includes('repair-skill'))).toBe(true)
    expect(states()['implement']).toBe('ok')
  })

  it('executes supervisor loop rounds until its until step succeeds (#737 AC-2)', async () => {
    setup()
    write(
      '.pair/adoption/tech/configurations/supervised.yaml',
      'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { retries: 0 }\n',
    )
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      `version: 1
name: supervisor
steps:
  rounds:
    kind: loop
    until: inspect
    max: 2
    on-max: escalate
    steps:
      inspect: { kind: generic, skill: my-skill }
      fix: { kind: generic, skill: fix-skill }
  repair: { kind: generic, skill: repair-skill }
`,
    )
    for (const skill of ['fix-skill', 'repair-skill'])
      write(`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`)
    const skills: string[] = []
    let inspections = 0
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          const prompt = input.promptText
          if (prompt.includes('my-skill')) {
            skills.push('inspect')
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced(
                ++inspections === 1
                  ? { status: 'failed', summary: 'needs fix', reason: 'dirty' }
                  : { status: 'ok', summary: 'clean' },
              ),
            })
          } else if (prompt.includes('fix-skill')) {
            skills.push('fix')
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced({ status: 'ok', summary: 'fixed' }),
            })
          } else if (prompt.includes('repair-skill')) {
            skills.push('repair')
            await callRetry(input, 'claude')
          } else
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: skills.length ? IMPLEMENTED : blocked,
            })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(skills).toEqual(['inspect', 'fix', 'inspect', 'repair'])
    expect(states()['implement']).toBe('ok')
  })

  it('keeps the existing escalation when no supervisor is declared', async () => {
    setup(false)
    expect(await run(['quick'], { 'pair-process-implement': () => blocked })).toBe(0)
    expect(launched).toHaveLength(1)
    expect(states()['implement']).toBe('blocked')
  })

  it('#737 F-01: supervisor remote checks cannot reach the code host', async () => {
    setup()
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      'version: 1\nname: supervisor\nsteps:\n  inspect: { kind: gate, with: { checks: [ci-green] } }\n',
    )
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const targets: string[][] = []
    hostProcess.mockImplementation(async (_bin, args) => {
      if (args.includes('ci')) targets.push([...args])
      return success()
    })
    await run(['quick'], { 'pair-process-implement': () => blocked })
    expect(states()['implement']).toBe('blocked')
    expect(targets).toHaveLength(0)
  })

  it.each([true, false])(
    'executes supervisor host gate and routes its result (success=%s) (#737 AC-2)',
    async gatePasses => {
      setup()
      write(
        '.pair/adoption/tech/configurations/supervised.yaml',
        'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { retries: 0 }\n',
      )
      write(
        '.pair/adoption/tech/workflows/supervisor.yaml',
        'version: 1\nname: supervisor\nsteps:\n  check: { kind: gate, gates: [quality-gate] }\n  repair: { kind: generic, skill: repair-skill }\n',
      )
      write('.claude/skills/repair-skill/SKILL.md', '# repair-skill\n')
      const gateCalls: string[] = []
      hostProcess.mockImplementation(async (bin, args) => {
        if (bin === '/usr/bin/env') {
          expect(args[0]).toBe('-i')
          gateCalls.push(args.slice(-3).join(' '))
          return { ...success(), status: gatePasses ? 0 : 1 }
        }
        return success()
      })
      let steps = 0
      let repairs = 0
      await run(
        ['quick'],
        {},
        { config: 'supervised' },
        {
          runIteration: async input => {
            if (input.promptText.includes('repair-skill')) {
              repairs++
              await callRetry(input, 'claude')
            } else {
              steps++
              input.onEvent?.({
                type: 'result',
                subtype: 'success',
                result: steps === 1 ? blocked : IMPLEMENTED,
              })
            }
            return { outcome: 'success', detail: 'terminal event: success' }
          },
        },
      )
      expect(gateCalls).toEqual(['/bin/sh -c true'])
      expect(repairs).toBe(gatePasses ? 1 : 0)
      expect(states()['implement']).toBe(gatePasses ? 'ok' : 'blocked')
    },
  )

  it.each([
    ['claude', /--mcp-config/],
    ['codex', /mcp_servers/],
  ])('launches the %s supervisor with MCP configuration', async (engine, mcpOption) => {
    setup()
    const calls: SpawnIterationInput[] = []
    await run(
      ['quick'],
      {},
      { engine },
      {
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1) {
            if (engine === 'codex')
              input.onEvent?.({
                type: 'item.completed',
                item: { type: 'agent_message', text: blocked },
              })
            else input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          }
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls.length).toBeGreaterThan(1)
    expect(calls[1]?.engine.id).toBe(engine)
    expect(calls[1]?.autonomyArgs).toEqual(
      engine === 'codex'
        ? [
            '--sandbox',
            'workspace-write',
            '--ignore-user-config',
            '--ignore-rules',
            '-c',
            'sandbox_workspace_write.network_access=false',
            '-c',
            'mcp_servers={}',
          ]
        : ['--permission-mode', 'default', '--restricted', '--strict-mcp-config'],
    )
    expect(buildEngineArgs(calls[1]!).join(' ')).toMatch(mcpOption)
    if (engine === 'claude') {
      const args = buildEngineArgs(calls[1]!)
      expect(args[args.indexOf('--allowedTools') + 1]?.split(',')).toEqual(
        ['retry', 'continue', 'wait', 'kill', 'park', 'ask-human'].map(
          name => `mcp__pair-supervisor__${name}`,
        ),
      )
    }
    if (engine === 'codex') {
      const args = buildEngineArgs(calls[1]!)
      expect(args).toContain('mcp_servers.pair-supervisor.default_tools_approval_mode="approve"')
      expect(args).toContain(
        'mcp_servers.pair-supervisor.enabled_tools=["retry","continue","wait","kill","park","ask-human"]',
      )
    }
    expect(calls[1]?.promptText).toContain('dirty worktree')
  })

  // Exercise the command and arguments delivered to each engine through the actual MCP bridge.
  const callRetry = async (
    input: SpawnIterationInput,
    engine: string,
    name = 'retry',
    toolArgs: Record<string, unknown> = { note: 'fixed', prompt: 'use repaired files' },
  ) => {
    const args = buildEngineArgs(input)
    let command: string
    let bridgeArgs: string[]
    if (engine === 'claude') {
      const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!)
      ;({ command, args: bridgeArgs } = config.mcpServers['pair-supervisor'])
    } else {
      const commandArg = args.find(arg => arg.startsWith('mcp_servers.pair-supervisor.command='))!
      const argsArg = args.find(arg => arg.startsWith('mcp_servers.pair-supervisor.args='))!
      command = JSON.parse(commandArg.slice(commandArg.indexOf('=') + 1))
      bridgeArgs = JSON.parse(argsArg.slice(argsArg.indexOf('=') + 1))
    }
    const child = spawn(command, bridgeArgs, { stdio: ['pipe', 'pipe', 'pipe'] })
    const lines = createInterface({ input: child.stdout })
    const replies = lines[Symbol.asyncIterator]()
    const request = async (id: number, method: string, params: unknown) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      const line = await replies.next()
      return JSON.parse(line.value as string)
    }
    try {
      await request(1, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      )
      return await request(2, 'tools/call', {
        name,
        arguments: toolArgs,
      })
    } finally {
      child.stdin.end()
      lines.close()
      child.kill()
    }
  }

  it.each([
    ['wait', { for: '1m', note: 'settling' }],
    ['kill', { note: 'stop' }],
    ['park', { note: 'needs attention' }],
  ])('#737 AC-3 applies %s through the host MCP bridge', async (directive, args) => {
    setup()
    let calls = 0
    let response: { result: { content: unknown } } | undefined
    const sleep = vi.fn(async (_ms: number) => {})
    await run(
      ['quick'],
      {},
      {},
      {
        clock: { now: () => 0, sleep },
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2) response = await callRetry(input, 'claude', directive, args)
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect.soft(response?.result.content).toEqual([{ type: 'text', text: 'applied' }])
    if (directive === 'wait') expect.soft(sleep).toHaveBeenCalledWith(60_000)
    if (directive === 'park') {
      expect.soft(states()['implement']).toBe('needs-decision')
      expect.soft(lines.join(' ')).toMatch(/parked/i)
    }
    if (directive === 'kill') {
      expect.soft(calls).toBe(2)
      expect.soft(lines.join(' ')).toMatch(/failed|stopped|killed/i)
      expect.soft(states()['implement']).not.toBe('ok')
    }
  })

  it('#737 AC-3 refuses continue on a protected review through the host MCP bridge', async () => {
    setup()
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  implement: { kind: implement }
  review: { kind: review, escalate: { blocked: stop } }
`,
    )
    let calls = 0
    let response: { result: { content: unknown } } | undefined
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls++
          if (calls === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          else if (calls === 2)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 3)
            response = await callRetry(input, 'claude', 'continue', { note: 'skip' })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(response?.result.content, lines.join(' ')).toEqual([
      { type: 'text', text: 'refused: protected step' },
    ])
    expect(states()['review']).toBe('blocked')
  })

  it('#737 AC-3 applies retry as an MCP control', async () => {
    setup()
    let calls = 0
    let response: { result: { content: unknown } } | undefined
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2) response = await callRetry(input, 'claude')
          else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(response?.result.content).toEqual([{ type: 'text', text: 'applied' }])
    expect(states()['implement']).toBe('ok')
  })

  it.each(['plain', 'loop'])('#737 AC-3 kill stops %s despite continue escalation', async shape => {
    setup()
    const steps =
      shape === 'plain'
        ? `  work: { kind: generic, skill: my-skill, escalate: { blocked: continue } }
  after: { kind: generic, skill: after-skill }`
        : `  rounds:
    kind: loop
    until: work
    max: 2
    on-max: escalate
    steps:
      work: { kind: generic, skill: my-skill, escalate: { blocked: continue } }
      after: { kind: generic, skill: after-skill }
  later: { kind: generic, skill: after-skill }`
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
${steps}
`,
    )
    write('.claude/skills/after-skill/SKILL.md', '# after\n')
    let calls = 0
    let response: { result: { content: unknown } } | undefined
    const prompts: string[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          prompts.push(input.promptText)
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2)
            response = await callRetry(input, 'claude', 'kill', { note: 'stop' })
          else
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: fenced({ status: 'ok', summary: 'done' }),
            })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect
      .soft(response?.result.content, lines.join(' '))
      .toEqual([{ type: 'text', text: 'applied' }])
    expect.soft(prompts.some(prompt => prompt.includes('after-skill'))).toBe(false)
    expect.soft(calls).toBe(2)
  })

  it.each(['invalid', '0s', '-1m'])(
    '#737 AC-3 refuses invalid wait duration %s',
    async duration => {
      setup()
      let calls = 0
      let response: { result: { content: Array<{ text: string }> } } | undefined
      const sleep = vi.fn(async (_ms: number) => {})
      await run(
        ['quick'],
        {},
        {},
        {
          clock: { now: () => 0, sleep },
          runIteration: async input => {
            calls++
            if (calls === 1)
              input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
            else if (calls === 2)
              response = await callRetry(input, 'claude', 'wait', {
                for: duration,
                note: 'settling',
              })
            return { outcome: 'success', detail: 'terminal event: success' }
          },
        },
      )
      expect(response?.result.content[0]?.text).toMatch(/^refused:/)
      expect(sleep).not.toHaveBeenCalled()
    },
  )

  it('#737 F-737-07 waits for the deadline when the supervisor exits during wait', async () => {
    setup()
    let release!: () => void
    let entered!: () => void
    const sleeping = new Promise<void>(resolve => {
      entered = resolve
    })
    const deadline = new Promise<void>(resolve => {
      release = resolve
    })
    let calls = 0
    let request: Promise<unknown> | undefined
    const running = run(
      ['quick'],
      {},
      {},
      {
        clock: {
          now: () => 0,
          sleep: async () => {
            entered()
            await deadline
          },
        },
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2) {
            request = callRetry(input, 'claude', 'wait', { for: '1m', note: 'settling' })
            await sleeping
          } else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    await sleeping
    try {
      for (let i = 0; i < 100; i++) await new Promise<void>(resolve => setImmediate(resolve))
      expect(calls).toBe(2)
    } finally {
      release()
      await running
      await request?.catch(() => undefined)
    }
  })

  it('#737 AC-3 resumes an interrupted wait without losing its remaining duration', async () => {
    setup()
    let now = 0
    let calls = 0
    const sleep = vi.fn(async (ms: number) => {
      if (now === 0) {
        now = 20_000
        throw new Error('interrupted')
      }
      now += ms
    })
    const over: Partial<WorkflowHostDependencies> = {
      clock: { now: () => now, sleep },
      runIteration: async input => {
        calls++
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2)
          await callRetry(input, 'claude', 'wait', { for: '1m', note: 'settling' })
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
    }
    await run(['quick'], {}, { runId: 'wait-resume' }, over).catch(() => undefined)
    await run(['quick'], {}, { runId: 'wait-resume' }, over)
    expect(sleep.mock.calls.map(call => call[0])).toEqual([60_000, 40_000])
  })

  it('#737 AC-3 recovers a wait after marker removal before retry is recorded', async () => {
    setup()
    let calls = 0
    const unlink = fs.unlink.bind(fs)
    const interrupted = vi.spyOn(fs, 'unlink').mockImplementation(async path => {
      await unlink(path)
      if (String(path).endsWith('supervisor-wait.json')) throw new Error('crash after removal')
    })
    const over: Partial<WorkflowHostDependencies> = {
      clock: { now: () => 0, sleep: async () => {} },
      runIteration: async input => {
        calls++
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2)
          await callRetry(input, 'claude', 'wait', { for: '1m', note: 'settling' })
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
    }
    await run(['quick'], {}, { runId: 'wait-crash' }, over).catch(() => undefined)
    interrupted.mockRestore()
    await run(['quick'], {}, { runId: 'wait-crash' }, over)
    expect(calls).toBe(3)
    expect(states('wait-crash')['implement']).toBe('ok')
  })

  it.each(['step', 'loop'])(
    '#737 F-737-09 replays an acknowledged kill after the %s state write fails',
    async target => {
      setup()
      if (target === 'loop')
        write(
          '.pair/adoption/tech/workflows/quick.yaml',
          `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [exhausted] }
steps:
  rounds:
    kind: loop
    until: work
    max: 1
    escalate: { exhausted: continue }
    steps:
      work: { kind: implement }
  later: { kind: implement }
`,
        )
      const writeFile = fs.writeFile.bind(fs)
      let acknowledged = false
      let calls = 0
      const interrupted = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, content) => {
        if (acknowledged && String(path).endsWith('state.json.tmp'))
          throw new Error('interrupted before state commit')
        await writeFile(path, content)
      })
      const over: Partial<WorkflowHostDependencies> = {
        runIteration: async input => {
          calls++
          if (calls === 1)
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: target === 'loop' ? fenced({ status: 'failed', summary: 'failed' }) : blocked,
            })
          else if (calls === 2) {
            const response = await callRetry(input, 'claude', 'kill', { note: 'stop' })
            expect(response?.result.content[0]?.text).toBe('applied')
            acknowledged = true
          } else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      }
      await run(['quick'], {}, { runId: 'kill-interrupted' }, over).catch(() => undefined)
      interrupted.mockRestore()
      expect(acknowledged).toBe(true)
      await run(['quick'], {}, { runId: 'kill-interrupted' }, over)
      await run(['quick'], {}, { runId: 'kill-interrupted' }, over)

      expect(calls).toBe(2)
      expect(states('kill-interrupted')[target === 'loop' ? 'rounds' : 'implement']).toBe('failed')
    },
  )

  it('#737 AC-3 keeps a killed run stopped on resume', async () => {
    setup()
    let calls = 0
    const over: Partial<WorkflowHostDependencies> = {
      runIteration: async input => {
        calls++
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2) await callRetry(input, 'claude', 'kill', { note: 'stop' })
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
    }
    await run(['quick'], {}, { runId: 'kill-resume' }, over)
    await run(['quick'], {}, { runId: 'kill-resume' }, over)
    expect(calls).toBe(2)
    expect(states('kill-resume')['implement']).not.toBe('ok')
  })

  it('#737 AC-3 resumes a parked directive without rerunning the supervisor', async () => {
    setup()
    let calls = 0
    const over: Partial<WorkflowHostDependencies> = {
      runIteration: async input => {
        calls++
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2) await callRetry(input, 'claude', 'park', { note: 'needs attention' })
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success', detail: 'terminal event: success' }
      },
    }
    await run(['quick'], {}, { runId: 'park-resume' }, over)
    expect(states('park-resume')['implement']).toBe('needs-decision')
    await run(['quick'], {}, { runId: 'park-resume' }, over)
    expect(calls).toBe(3)
    expect(states('park-resume')['implement']).toBe('ok')
  })

  it('#737 AC-2 separates the Claude prompt from variadic MCP configuration', async () => {
    setup()
    let calls = 0
    let args: string[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2) {
            args = buildEngineArgs(input)
            await callRetry(input, 'claude')
          } else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(args).toContain('--mcp-config')
    expect(args.at(-2)).toBe('--')
    expect(args.at(-1)).toContain('my-skill')
  })

  it('#737 AC-3 refuses an unsafe retry prompt before acknowledging and accepts a correction', async () => {
    setup()
    let calls = 0
    const responses: string[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls === 2) {
            const invalid = await callRetry(input, 'claude', 'retry', {
              note: 'preserve',
              prompt: 'Preserve changes using `git stash`.',
            })
            responses.push(invalid.result.content[0].text)
            const corrected = await callRetry(input, 'claude', 'retry', {
              note: 'preserve',
              prompt: 'Preserve changes safely before retry.',
            })
            responses.push(corrected.result.content[0].text)
          } else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(responses[0]).toMatch(/^refused:/)
    expect(responses[1]).toBe('applied')
    expect(states()['implement']).toBe('ok')
  })

  it('#737 AC-10 records supervisor consumption and includes it in run totals', async () => {
    setup()
    let parentCalls = 0
    const usage = (input: number, output: number) => ({
      input_tokens: input,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: output,
    })
    await run(
      ['quick'],
      {},
      { telemetry: true },
      {
        runIteration: async input => {
          if (input.promptText.includes('my-skill')) {
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: 'repairing',
              usage: usage(70, 7),
            })
            await callRetry(input, 'claude')
          } else {
            input.onEvent?.({
              type: 'result',
              subtype: 'success',
              result: ++parentCalls === 1 ? blocked : IMPLEMENTED,
              usage: usage(10, 1),
            })
          }
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(states()['implement']).toBe('ok')
    const records = fs
      .readFileSync(join(runDir(), 'telemetry.jsonl'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    const interventions = records.filter(row => row.directive?.do === 'retry')
    expect.soft(interventions).toHaveLength(1)
    expect.soft(interventions[0]).toMatchObject({
      directive: { do: 'retry' },
      tokens: {
        read: { value: 70, source: 'measured' },
        cached: { value: 0, source: 'measured' },
        written: { value: 7, source: 'measured' },
      },
    })
    expect.soft(interventions[0]?.durationMs).toBeGreaterThan(0)
    expect(records.at(-1)).toMatchObject({
      type: 'run',
      tokens: {
        read: { value: 90, source: 'measured' },
        cached: { value: 0, source: 'measured' },
        written: { value: 9, source: 'measured' },
      },
    })
  })

  it('#737 AC-10 accounts for a thrown supervisor launch before its retry', async () => {
    setup()
    let parentCalls = 0
    let supervisorCalls = 0
    await run(
      ['quick'],
      {},
      { telemetry: true },
      {
        runIteration: async input => {
          const supervisor = input.promptText.includes('my-skill')
          const count = supervisor ? ++supervisorCalls : ++parentCalls
          const value = supervisor ? (count === 1 ? 30 : 70) : 10
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result: supervisor ? 'working' : count === 1 ? blocked : IMPLEMENTED,
            usage: {
              input_tokens: value,
              output_tokens: value / 10,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          })
          if (supervisor && count === 1) throw new Error('launch crashed')
          if (supervisor) await callRetry(input, 'claude')
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(supervisorCalls).toBe(2)
    expect(states()['implement']).toBe('ok')
    const records = fs
      .readFileSync(join(runDir(), 'telemetry.jsonl'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    const supervisors = records.filter(row => row.type === 'supervisor')
    expect.soft(supervisors).toHaveLength(2)
    expect.soft(supervisors.map(row => row.tokens.read.value)).toEqual([30, 70])
    expect(records.at(-1)).toMatchObject({
      type: 'run',
      tokens: { read: { value: 120 }, written: { value: 12 } },
    })
  })

  it('#737 AC-10 accounts for every supervisor workflow step without leaking directive text', async () => {
    setup()
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      'version: 1\nname: supervisor\nsteps:\n  inspect: { kind: generic, skill: my-skill }\n  repair: { kind: generic, skill: repair-skill }\n',
    )
    write('.claude/skills/repair-skill/SKILL.md', '# repair\n')
    let parentCalls = 0
    const secret = 'private-credential-example-737'
    await run(
      ['quick'],
      {},
      { telemetry: true },
      {
        runIteration: async input => {
          const inspect = input.promptText.includes('my-skill')
          const repair = input.promptText.includes('repair-skill')
          const value = inspect ? 30 : repair ? 70 : 10
          const result = inspect
            ? fenced({ status: 'ok', summary: 'inspected' })
            : repair
              ? 'repairing'
              : ++parentCalls === 1
                ? blocked
                : IMPLEMENTED
          input.onEvent?.({
            type: 'result',
            subtype: 'success',
            result,
            usage: {
              input_tokens: value,
              output_tokens: value / 10,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          })
          if (repair) await callRetry(input, 'claude', 'retry', { prompt: secret, note: secret })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(states()['implement']).toBe('ok')
    const text = fs.readFileSync(join(runDir(), 'telemetry.jsonl'))
    const records = text
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    const supervisors = records.filter(row => row.type === 'supervisor')
    expect.soft(supervisors.reduce((sum, row) => sum + row.tokens.read.value, 0)).toBe(100)
    expect.soft(supervisors.some(row => row.directive?.do === 'retry')).toBe(true)
    expect.soft(text).not.toContain(secret)
    expect(records.at(-1)).toMatchObject({
      type: 'run',
      tokens: { read: { value: 120 }, written: { value: 12 } },
    })
  })

  it('posts a marker question when ask-human is applied (#737 AC-4)', async () => {
    setup()
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`rucka\`\n`,
    )
    const operations: Array<{ action: string; data: Record<string, unknown> }> = []
    hostProcess.mockImplementation(async (_bin, args) => {
      const [, action, , raw] = args
      operations.push({ action: action!, data: JSON.parse(raw ?? '{}') })
      return success('{}')
    })
    const calls: SpawnIterationInput[] = []
    let response: { result: { content: unknown } } | undefined
    let now = 0
    await run(
      ['quick'],
      {},
      {},
      {
        clock: {
          now: () => now,
          sleep: async ms => {
            now += ms
          },
        },
        runIteration: async input => {
          calls.push(input)
          if (calls.length === 1)
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          else if (calls.length === 2)
            response = await callRetry(input, 'claude', 'ask-human', {
              question: 'Which fix?',
              options: ['clean', 'keep'],
              recommend: 'clean',
              note: 'dirty worktree',
            })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(response?.result.content).toEqual([{ type: 'text', text: 'applied' }])
    const question = operations.find(op => op.action === 'comment-on-card')
    expect(question?.data['marker']).toBeTruthy()
    expect(JSON.stringify(question?.data)).toContain('Which fix?')
    expect(JSON.stringify(question?.data)).toContain('clean')
    expect(JSON.stringify(question?.data)).toContain('dirty worktree')
  })

  // The host owns the PM adapter and the clock. These fakes model its public boundaries.
  const humanBoundary = () => {
    let now = Date.parse('2026-11-28T12:00:00Z')
    let block = ''
    const commentOnCard = vi.fn(async ({ body }: { body: string }) => {
      block = body.match(/[a-z0-9][a-z0-9.-]*\.json@[0-9a-f]{12}/)?.[0] ?? ''
      return { id: 'question' }
    })
    const decision = (login: string, reason: string) => ({
      id: login,
      authorLogin: login,
      authorIsUser: true,
      performedViaApp: false,
      createdAt: new Date(now + 1).toISOString(),
      updatedAt: new Date(now + 1).toISOString(),
      body: fenced({
        schemaVersion: 1,
        kind: 'maintainer-decision',
        story: '627',
        block,
        choice: 'decide',
        reason,
      }),
    })
    return {
      pm: {
        commentOnCard,
        listCardComments: vi.fn(async () => [] as ReturnType<typeof decision>[]),
      },
      decision,
      clock: {
        now: () => now,
        sleep: vi.fn(async (ms: number) => {
          now += ms
        }),
      },
    }
  }
  const humanRun = (boundary: ReturnType<typeof humanBoundary>) => {
    let calls = 0
    const launchedEvents: string[] = []
    const over = {
      ...boundary,
      runIteration: async (input: SpawnIterationInput) => {
        calls++
        launchedEvents.push(input.promptText)
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2)
          await callRetry(input, 'claude', 'ask-human', {
            question: 'Which fix?',
            options: ['clean', 'keep'],
            recommend: 'clean',
            note: 'dirty worktree',
          })
        else if (input.promptText.includes('human-answer')) await callRetry(input, 'claude')
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success' as const, detail: 'terminal event: success' }
      },
    } as WorkflowHostDependencies
    return { over, launchedEvents }
  }

  it('ignores another author and passes the later maintainer decision to the supervisor (#737 AC-5)', async () => {
    setup()
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`rucka\`\n`,
    )
    const boundary = humanBoundary()
    boundary.pm.listCardComments
      .mockImplementationOnce(async () => [boundary.decision('other', 'keep')])
      .mockImplementation(async () => [
        boundary.decision('other', 'keep'),
        boundary.decision('rucka', 'clean'),
      ])
    const { over, launchedEvents } = humanRun(boundary)
    await run(['quick'], {}, {}, over)
    expect(boundary.pm.listCardComments.mock.calls.length).toBeGreaterThan(1)
    const answer = launchedEvents.find(prompt => prompt.includes('human-answer'))
    expect(JSON.parse(answer!.split('\n').at(-1)!)).toMatchObject({
      event: 'human-answer',
      answer: 'clean',
    })
    expect(answer).not.toContain('"answer":"keep"')
    expect(states()['implement']).toBe('ok')
    expect(fs.readFileSync(join(runDir(), 'events.jsonl'))).toMatch(/ignored/i)
  })

  it('parks after no answer and rereads the card on resume (#737 AC-6)', async () => {
    setup()
    const boundary = humanBoundary()
    const { over } = humanRun(boundary)
    expect.soft(await run(['quick'], {}, { runId: 'human-wait' }, over)).toBe(0)
    expect(lines.join(' ')).toMatch(/parked.*no answer/i)
    expect(boundary.pm.listCardComments).toHaveBeenCalled()
    const reads = boundary.pm.listCardComments.mock.calls.length
    expect.soft(await run(['quick'], {}, { runId: 'human-wait' }, over)).toBe(0)
    expect(boundary.pm.listCardComments.mock.calls.length).toBeGreaterThan(reads)
    expect(boundary.pm.commentOnCard).toHaveBeenCalledTimes(1)
  })

  it.each(['initial', 'resume'])(
    '#737 F-737-06 escalates after an answered question when supervisor budget is spent (%s)',
    async phase => {
      setup()
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `version: 1
name: quick
supervisor: { uses: supervisor, mode: on-demand, on: [blocked] }
steps:
  implement: { kind: implement, escalate: { blocked: { do: stop, comment: 'Fallback: {reason}' } } }
`,
      )
      write(
        '.pair/adoption/tech/way-of-working.md',
        `${REGISTRY}\n## Assignment\n- ` + '`default-assignee`: `rucka`\n',
      )
      write(
        '.pair/adoption/tech/configurations/supervised.yaml',
        'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { max: 1 }\n',
      )
      const boundary = humanBoundary()
      if (phase === 'initial')
        boundary.pm.listCardComments.mockImplementation(async () => [
          boundary.decision('rucka', 'clean'),
        ])
      const { over } = humanRun(boundary)
      await run(['quick'], {}, { runId: 'answered-exhausted', config: 'supervised' }, over)
      if (phase === 'resume') {
        boundary.pm.listCardComments.mockImplementation(async () => [
          boundary.decision('rucka', 'clean'),
        ])
        lines.length = 0
        await run(['quick'], {}, { runId: 'answered-exhausted', config: 'supervised' }, over)
      }
      expect(lines.join(' ')).not.toMatch(/no answer/i)
      expect(lines.join(' ')).toMatch(/escalation comment was not written/i)
      expect(states('answered-exhausted')['implement']).toBe('blocked')
    },
  )

  it.each(['initial', 'resume'])(
    '#737 AC-6 reports a parked supervisor question to the batch without releasing dependents on %s',
    async phase => {
      setup()
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge fixture')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      const boundary = humanBoundary()
      if (phase === 'resume') {
        const { over } = humanRun(boundary)
        await run(['quick'], {}, { runId: 'quick-627' }, over)
        lines.length = 0
      }
      const launches: string[] = []
      let calls = 0
      await run(
        ['quick'],
        {},
        { card: '627,628', verbose: true },
        {
          ...boundary,
          readSelection: async () => ({
            cards: ['627', '628'].map(id => ({
              id,
              title: `Story ${id}`,
              body: '',
              labels: [],
              boardState: null,
              closed: false,
              prerequisites: id === '628' ? ['627'] : [],
            })),
          }),
          runIteration: async input => {
            calls++
            launches.push(input.cwd)
            if (calls === 1)
              input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
            else if (calls === 2)
              await callRetry(input, 'claude', 'ask-human', {
                question: 'Which fix?',
                options: ['clean', 'keep'],
                recommend: 'clean',
                note: 'decision',
              })
            else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
            return { outcome: 'success', detail: 'terminal event: success' }
          },
        },
      )
      expect.soft(lines.join('\n')).toMatch(/#627: parked/)
      expect.soft(lines.join('\n')).toMatch(/#628: waiting.*627/)
      expect(launches.some(path => path.endsWith('/628'))).toBe(false)
    },
  )

  it('restores an interrupted human wait and reads the answer on resume (#737 AC-6)', async () => {
    setup()
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`rucka\`\n`,
    )
    const boundary = humanBoundary()
    boundary.clock.sleep.mockRejectedValueOnce(new Error('host interrupted'))
    const { over, launchedEvents } = humanRun(boundary)
    await run(['quick'], {}, { runId: 'interrupted' }, over).catch(() => undefined)
    expect(boundary.pm.commentOnCard).toHaveBeenCalledTimes(1)
    expect(boundary.clock.sleep).toHaveBeenCalledTimes(1)
    boundary.pm.listCardComments.mockImplementation(async () => [
      boundary.decision('rucka', 'clean'),
    ])
    await run(['quick'], {}, { runId: 'interrupted' }, over)
    expect(boundary.pm.listCardComments).toHaveBeenCalled()
    expect(
      launchedEvents.some(prompt => prompt.includes('human-answer') && prompt.includes('clean')),
    ).toBe(true)
    expect(launchedEvents.filter(prompt => prompt.includes('pair-process-implement'))).toHaveLength(
      2,
    )
    expect(states('interrupted')['implement']).toBe('ok')
    expect(boundary.pm.commentOnCard).toHaveBeenCalledTimes(1)
  })

  it('#737 F-09 reuses a confirmed directive if saving the human outcome was interrupted', async () => {
    setup()
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`rucka\`\n`,
    )
    const boundary = humanBoundary()
    boundary.pm.listCardComments.mockImplementation(async () => [
      boundary.decision('rucka', 'clean'),
    ])
    const { over, launchedEvents } = humanRun(boundary)
    const writeFile = fs.writeFile.bind(fs)
    const failResult = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, content) => {
      if (String(path).includes('supervisor-question.json.') && JSON.parse(String(content)).result)
        throw new Error('interrupted after supervisor acknowledgment')
      await writeFile(path, content)
    })
    await run(['quick'], {}, { runId: 'answer-interrupted' }, over).catch(() => undefined)
    failResult.mockRestore()
    await run(['quick'], {}, { runId: 'answer-interrupted' }, over)

    expect(launchedEvents.filter(prompt => prompt.includes('human-answer'))).toHaveLength(1)
    expect(states('answer-interrupted')['implement']).toBe('ok')
  })

  it('resolves code-host-assignee before default-assignee regardless of declaration order (#737 AC-5)', async () => {
    setup()
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`fallback\`\n- \`code-host-assignee\`: \`rucka\`\n`,
    )
    const boundary = humanBoundary()
    boundary.pm.listCardComments.mockImplementation(async () => [
      boundary.decision('rucka', 'clean'),
    ])
    const { over, launchedEvents } = humanRun(boundary)
    await run(['quick'], {}, {}, over)
    expect(
      launchedEvents.some(prompt => prompt.includes('human-answer') && prompt.includes('clean')),
    ).toBe(true)
    expect(states()['implement']).toBe('ok')
  })

  it('resumes a second question without reposting or applying the first answer (#737 AC-5, AC-6)', async () => {
    setup()
    write(
      '.pair/adoption/tech/way-of-working.md',
      `${REGISTRY}\n## Assignment\n- \`default-assignee\`: \`rucka\`\n`,
    )
    const boundary = humanBoundary()
    let reads = 0
    boundary.pm.listCardComments.mockImplementation(async () =>
      ++reads === 1 ? [boundary.decision('rucka', 'first')] : [],
    )
    const prompts: string[] = []
    let calls = 0
    const over = {
      ...boundary,
      runIteration: async (input: SpawnIterationInput) => {
        calls++
        prompts.push(input.promptText)
        if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
        else if (calls === 2 || calls === 3)
          await callRetry(input, 'claude', 'ask-human', {
            question: calls === 2 ? 'First?' : 'Second?',
            options: ['yes', 'no'],
            recommend: 'yes',
            note: 'decision',
          })
        else if (input.promptText.includes('human-answer')) await callRetry(input, 'claude')
        else input.onEvent?.({ type: 'result', subtype: 'success', result: IMPLEMENTED })
        return { outcome: 'success' as const, detail: 'terminal event: success' }
      },
    } as WorkflowHostDependencies
    await run(['quick'], {}, { runId: 'nested-wait' }, over)
    expect(boundary.pm.commentOnCard).toHaveBeenCalledTimes(2)
    expect(lines.join(' ')).toMatch(/parked.*no answer/i)
    boundary.pm.listCardComments.mockImplementation(async () => [
      boundary.decision('rucka', 'second'),
    ])
    await run(['quick'], {}, { runId: 'nested-wait' }, over)
    expect(boundary.pm.commentOnCard).toHaveBeenCalledTimes(2)
    expect(
      prompts.some(prompt => prompt.includes('human-answer') && prompt.includes('second')),
    ).toBe(true)
    expect(states('nested-wait')['implement']).toBe('ok')
  })

  it.each(['claude', 'codex'])(
    'retries after a failed %s supervisor with history and MCP directive',
    async engine => {
      setup()
      const calls: SpawnIterationInput[] = []
      let response: { result: { content: unknown } } | undefined
      await run(
        ['quick'],
        {},
        { engine },
        {
          runIteration: async input => {
            calls.push(input)
            if (calls.length === 1 || calls.length === 4) {
              const text = calls.length === 1 ? blocked : IMPLEMENTED
              if (engine === 'codex')
                input.onEvent?.({ type: 'item.completed', item: { type: 'agent_message', text } })
              else input.onEvent?.({ type: 'result', subtype: 'success', result: text })
            } else if (calls.length === 2) throw new Error('crash')
            else if (calls.length === 3) response = await callRetry(input, engine)
            return { outcome: 'success', detail: 'terminal event: success' }
          },
        },
      )
      expect(response?.result.content).toEqual([{ type: 'text', text: 'applied' }])
      expect(calls).toHaveLength(4)
      expect(calls[2]?.promptText).toContain('dirty worktree')
      expect(calls[2]?.promptText).toContain('inspect the blocked worktree')
      const history = JSON.parse(calls[2]!.promptText.split('\n').at(-1)!).history
      expect(history).toEqual(
        expect.arrayContaining([expect.objectContaining({ event: 'blocked' })]),
      )
      expect(calls[3]?.promptText).toContain('use repaired files')
      expect(states()['implement']).toBe('ok')
    },
  )

  it.each([0, 1, 3])('honors configured supervisor retries %i', async retries => {
    setup()
    write(
      '.pair/adoption/tech/configurations/supervised.yaml',
      `version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { retries: ${retries} }\n`,
    )
    let calls = 0
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          calls++
          if (calls === 1) input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(calls).toBe(2 + retries)
    expect(states()['implement']).toBe('blocked')
  })

  it('escalates after the configured intervention max despite repeated retry directives', async () => {
    setup()
    write(
      '.pair/adoption/tech/configurations/supervised.yaml',
      'version: 1\nname: supervised\ndefaults: { engine: claude }\nsupervisor: { max: 1 }\n',
    )
    let stepCalls = 0
    let supervisorCalls = 0
    await run(
      ['quick'],
      {},
      { config: 'supervised' },
      {
        runIteration: async input => {
          if (input.promptText.startsWith('Run my-skill.')) {
            supervisorCalls++
            const response = await callRetry(input, 'claude')
            expect(response.result.content).toEqual([{ type: 'text', text: 'applied' }])
          } else {
            stepCalls++
            input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          }
          return { outcome: 'success', detail: 'terminal event: success' }
        },
      },
    )
    expect(stepCalls).toBe(2)
    expect(supervisorCalls).toBe(1)
    expect(states()['implement']).toBe('blocked')
  })

  it.each(['crash', 'timeout', 'no directive'] as const)(
    'relaunches after %s with durable history, then escalates after the default two retries',
    async failure => {
      setup()
      const calls: SpawnIterationInput[] = []
      const runIteration = async (input: SpawnIterationInput) => {
        calls.push(input)
        if (calls.length === 1) {
          input.onEvent?.({ type: 'result', subtype: 'success', result: blocked })
          return { outcome: 'success' as const, detail: 'terminal event: success' }
        }
        if (failure === 'crash') throw new Error('supervisor crashed')
        if (failure === 'timeout') return { outcome: 'failed' as const, detail: 'timed out (idle)' }
        return { outcome: 'success' as const, detail: 'terminal event: success' }
      }
      expect(await run(['quick'], {}, {}, { runIteration })).toBe(0)
      expect(calls).toHaveLength(4)
      expect(calls[1]?.promptText).toContain('dirty worktree')
      const events = fs
        .readFileSync(join(runDir(), 'events.jsonl'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
      expect(events).toEqual(
        expect.arrayContaining([expect.objectContaining({ event: 'blocked' })]),
      )
      expect(calls[2]?.promptText).toContain('history')
      expect(calls[3]?.promptText).toContain('history')
      expect(states()['implement']).toBe('blocked')
    },
  )
})

it('reports a missing escalation comment to the console while the run stays parked (#728 AC-8)', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `${QUICK}    escalate: { needs-decision: { do: stop, comment: 'Decision: {reason}' } }\n`,
  )

  expect(
    await run(['quick'], {
      ...OK,
      'pair-process-review': () =>
        fenced({ status: 'needs-decision', summary: 'waiting', reason: 'pick A or B' }),
    }),
  ).toBe(0)

  expect(states()['review']).toBe('needs-decision')
  expect(lines.join('\n')).toMatch(/comment.*(?:not written|could not be written)/i)
})

const MAPPING = `## State Mapping

| Board State | Macrostate |
| --- | --- |
| Inbox | Draft |
| Planned | Ready |
| Building | In Progress |
| Checking | Review |
| Finished | Done |
`

describe('card state (AC-13)', () => {
  // A fake board that remembers the state it was given; `current` is what the card holds at the start.
  const withBoard = (
    setState: (card: string, state: string) => Promise<void>,
    current: string | null | Error = null,
  ) => {
    let now = current
    return {
      board: {
        getState: async () => {
          if (now instanceof Error) throw now
          return now
        },
        setState: async (card: string, state: string) => {
          await setState(card, state)
          now = state
        },
      },
    }
  }
  beforeEach(() => write('.pair/adoption/tech/way-of-working.md', REGISTRY + MAPPING))

  it('sets Building when implement starts, Checking when review starts, and prints each', async () => {
    const writes: string[] = []
    const board = withBoard(async (card, state) => void writes.push(`${card}:${state}`))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['627:Building', '627:Checking'])
    expect(lines).toContain('  Card 627: state Building')
  })

  it('a step key overrides the kind: none sets nothing, Done is set when the step ends ok', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('kind: implement\n', 'kind: implement\n    state: none\n').replace(
        'kind: review\n',
        'kind: review\n    state: Done\n',
      ),
    )
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['Finished'])
  })

  it('never moves back: a card in Checking (Review) stays there through fix', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `${QUICK.replace('kind: review', 'kind: review\n    on-failed: continue')}  fix:\n    kind: fix\n`,
    )
    const fixed = fenced({ status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] })
    const skills = { ...OK, 'pair-process-fix': () => fixed }
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state), 'Checking')
    expect(await run(['quick'], skills, {}, board)).toBe(0)
    expect(launched).toHaveLength(3)

    expect(writes).toEqual([])
  })

  it('moves forward: a card in Building gets Checking when review starts', async () => {
    const writes: string[] = []
    const board = withBoard(async (_card, state) => void writes.push(state), 'Building')
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual(['Checking'])
  })

  it('a failed read is a warning, sets nothing, and the run goes on', async () => {
    const writes: string[] = []
    const board = withBoard(async (_c, state) => void writes.push(state), new Error('no read'))
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(writes).toEqual([])
    expect(lines.some(line => line.includes('Warning: card state Building not set: no read'))).toBe(
      true,
    )
  })

  it('a failed write is a warning and the run goes on', async () => {
    const board = withBoard(async () => {
      throw new Error('no board')
    })
    expect(await run(['quick'], OK, {}, board)).toBe(0)

    expect(
      lines.some(line => line.includes('Warning: card state Building not set: no board')),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  describe('#723 T-5 workflow assignment (AC-6, AC-8)', () => {
    const implementOnly = (assign?: string) => `version: 1
name: quick
${assign === undefined ? '' : `assign: ${assign}\n`}steps:
  implement: { kind: implement }
`

    const assignmentHost = (
      actions: string[],
      response = success(JSON.stringify({ status: 'assigned' })),
    ) => {
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge fixture')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      hostProcess.mockImplementation(async (bin, args) => {
        if (bin === 'sh') {
          expect(args).toEqual(['-c', 'true'])
          actions.push('host:gate')
          return success()
        }
        const [, operation, card, raw] = args
        expect(operation).toBe('assign-card')
        expect(card).toBe('627')
        const { assign } = JSON.parse(raw ?? '{}')
        actions.push(`assign:${assign}`)
        return assign === 'none' ? success(JSON.stringify({ status: 'unchanged' })) : response
      })
    }

    it('applies the workflow default and step overrides before board writes and execution', async () => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${implementOnly('me')}  review: { kind: review, assign: alice }
  finish: { kind: gate, gates: [quality-gate], assign: unassign }
`,
      )
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(async (_card, state) => void actions.push(`board:${state}`))
      const skills = {
        'pair-process-implement': () => {
          actions.push('agent:implement')
          return IMPLEMENTED
        },
        'pair-process-review': () => {
          actions.push('agent:review')
          return REVIEWED
        },
      }

      expect(await run(['quick'], skills, {}, board)).toBe(0)

      expect(actions).toEqual([
        'assign:me',
        'board:Building',
        'agent:implement',
        'assign:alice',
        'board:Checking',
        'agent:review',
        'assign:unassign',
        'host:gate',
      ])
      expect(launched[0]?.promptText).toContain('- assignee: none')
      expect(launched[1]?.promptText).not.toContain('- assignee:')
      expect(states()).toEqual({ implement: 'ok', review: 'ok', finish: 'ok' })
    })

    it('#723 F8: claims before applying a start-state override and launching implement', async () => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        implementOnly().replace('kind: implement', 'kind: implement, state: Review'),
      )
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(
        async (_card, state) => void actions.push(`board:${state}`),
        'Planned',
      )
      const skills = {
        'pair-process-implement': () => {
          actions.push('agent:implement')
          return IMPLEMENTED
        },
      }

      expect(await run(['quick'], skills, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me', 'board:Checking', 'agent:implement'])
      expect(launched[0]?.promptText).toContain('- assignee: none')
      expect(launched[0]?.promptText).toContain('- board-state: managed')
    })

    it('suppresses skill assignment for explicit none without asking the host to change ownership', async () => {
      write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('none'))
      const actions: string[] = []
      assignmentHost(actions)

      expect(
        await run(
          ['quick'],
          OK,
          {},
          withBoard(async () => {}),
        ),
      ).toBe(0)

      expect(actions.every(action => action === 'assign:none')).toBe(true)
      expect(launched[0]?.promptText).toContain('- assignee: none')
    })

    it('reuses the frozen workflow assignment when the authored default changes before resume', async () => {
      const path = '.pair/adoption/tech/workflows/quick.yaml'
      write(path, implementOnly('me'))
      const actions: string[] = []
      assignmentHost(actions)
      const board = withBoard(async () => {})
      const failed = () => fenced({ status: 'failed', summary: 'gate red' })
      expect(await run(['quick'], { 'pair-process-implement': failed }, {}, board)).toBe(1)
      actions.length = 0
      write(path, implementOnly('none'))

      expect(await run(['quick'], OK, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me'])
      expect(states()).toEqual({ implement: 'ok' })
    })

    it.each([
      ['write denied', success(JSON.stringify({ status: 'warning', reason: 'write denied' }))],
      ['read-back unavailable', { ...success(), status: 1, stderr: 'read-back unavailable' }],
    ])(
      'warns on %s and still runs implement with assignment disabled',
      async (reason, response) => {
        write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('me'))
        const actions: string[] = []
        assignmentHost(actions, response)

        expect(
          await run(
            ['quick'],
            OK,
            {},
            withBoard(async () => {}),
          ),
        ).toBe(0)

        expect(actions).toEqual(['assign:me'])
        expect(lines.some(line => line.includes('Warning:') && line.includes(reason))).toBe(true)
        expect(launched[0]?.promptText).toContain('- assignee: none')
        expect(states()).toEqual({ implement: 'ok' })
      },
    )

    it('skips a held card before the first board write or launch and names its owners', async () => {
      write('.pair/adoption/tech/workflows/quick.yaml', implementOnly('me'))
      const actions: string[] = []
      assignmentHost(actions, success(JSON.stringify({ status: 'held', owners: ['alice', 'bob'] })))
      const board = withBoard(async (_card, state) => void actions.push(`board:${state}`))

      expect(await run(['quick'], OK, {}, board)).toBe(0)

      expect(actions).toEqual(['assign:me'])
      expect(launched).toEqual([])
      expect(
        lines.some(line => /skipp/i.test(line) && line.includes('alice') && line.includes('bob')),
      ).toBe(true)
    })

    it.each(['implement', 'rounds/review'])(
      '#723 F6: a held %s resumes at execution one',
      async step => {
        const inLoop = step === 'rounds/review'
        const definition = inLoop
          ? `${implementOnly('none')}  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review, assign: me }
`
          : implementOnly('me')
        write('.pair/adoption/tech/workflows/quick.yaml', definition)
        const board = withBoard(async () => {})
        const telemetry = () =>
          fs
            .readFileSync(join(runDir(), 'telemetry.jsonl'))
            .trimEnd()
            .split('\n')
            .map(line => JSON.parse(line) as RunTelemetry | StepTelemetry)
        const executions = () =>
          (JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile).steps[step]
            ?.executions ?? 0

        assignmentHost([], success(JSON.stringify({ status: 'held', owners: ['alice'] })))
        expect(await run(['quick'], OK, { telemetry: true }, board)).toBe(0)
        expect.soft(executions()).toBe(0)
        expect(launched).toHaveLength(inLoop ? 1 : 0)
        expect(telemetry().at(-1)).toMatchObject({
          type: 'run',
          status: 'skipped',
          steps: inLoop ? 1 : 0,
        })

        assignmentHost([])
        expect(await run(['quick'], OK, { telemetry: true }, board)).toBe(0)
        expect.soft(executions()).toBe(1)
        expect(launched).toHaveLength(inLoop ? 2 : 1)
        const executionsOfStep = telemetry().flatMap(row =>
          row.type === 'step' && row.step === step ? [row.attempt] : [],
        )
        expect(executionsOfStep).toEqual([1])
        expect(telemetry().at(-1)).toMatchObject({ type: 'run', status: 'done' })
      },
    )
  })
})

it('#701 AC-2 names the approval blocking dependents and how to resume', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `version: 1
name: quick
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) =>
    success(JSON.stringify(args[1] === 'approval-target' ? { pr: 12, head: HEAD } : {})),
  )
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10', '11'].map(id => ({
      id,
      title: `Card ${id}`,
      body: '',
      labels: [],
      boardState: 'Ready',
      closed: false,
      prerequisites: id === '9' ? [] : ['9'],
    })),
  })
  const result = await run(
    ['quick'],
    {},
    { root: '641', card: undefined, verbose: true },
    { readSelection },
  )
  expect(result, lines.join('\n')).toBe(0)
  expect(lines.some(line => /#9: parked/.test(line))).toBe(true)
  expect(lines.some(line => /#10: waiting/.test(line))).toBe(true)
  expect(lines.some(line => /#11: waiting/.test(line))).toBe(true)
  expect(lines.some(line => /2 cards? waiting for (?:the )?approval of #9/i.test(line))).toBe(true)
  expect(lines.some(line => /resume/i.test(line) && /command/i.test(line))).toBe(true)
})

describe('#723 T-7 held cards in a batch (AC-4)', () => {
  it.each([
    { source: 'explicit assignment', declaresAssign: true, routing: '' },
    { source: 'implicit assignment', declaresAssign: false, routing: '' },
    {
      source: 'implicit assignment with on-failed: continue',
      declaresAssign: false,
      routing: ', on-failed: continue',
    },
  ])(
    'skips for $source, runs independent work, and retries after release',
    async ({ declaresAssign, routing }) => {
      const definition = `version: 1
name: quick
${declaresAssign ? 'assign: me\n' : ''}steps:
  implement: { kind: implement${routing} }
  finish: { kind: generic, skill: my-skill }
`
      write('.pair/adoption/tech/workflows/quick.yaml', definition)
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge fixture')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      write('.pair/adoption/tech/way-of-working.md', REGISTRY + MAPPING)

      let held = true
      const boardWrites: string[] = []
      const assignmentChecks: string[] = []
      hostProcess.mockImplementation(async (_bin, args) => {
        const [, operation, card] = args
        expect(operation).toBe('assign-card')
        assignmentChecks.push(card!)
        return success(
          JSON.stringify(
            card === '627' && held ? { status: 'held', owners: ['alice'] } : { status: 'assigned' },
          ),
        )
      })
      const workflow: Partial<WorkflowHostDependencies> = {
        board: {
          getState: async () => null,
          setState: async id => void boardWrites.push(id),
        },
        readSelection: async () => ({
          cards: ['627', '628', '629'].map(id => ({
            id,
            title: `Story ${id}`,
            body: '',
            labels: [],
            boardState: null,
            closed: false,
            prerequisites: id === '629' ? ['627'] : [],
          })),
        }),
      }
      const skills = {
        'my-skill': () => fenced({ status: 'ok', summary: 'Finished' }),
        'pair-process-implement': () => IMPLEMENTED,
      }
      const batch = () => run(['quick'], skills, { card: '627,628,629', verbose: true }, workflow)
      const launches = () =>
        launched.map(({ cwd, promptText }) => `${basename(cwd)}:${skillOf(promptText)}`)
      const summary = (id: string) => lines.find(line => line.trimStart().startsWith(`#${id}:`))

      expect.soft(await batch()).toBe(0)
      expect.soft(launches()).toEqual(['628:pair-process-implement', '628:my-skill'])
      expect.soft(assignmentChecks).toEqual(declaresAssign ? ['627', '628', '628'] : ['627', '628'])
      expect.soft(summary('627')).toMatch(/#627: skipped.*alice.*card-held/)
      expect.soft(boardWrites).not.toContain('627') // #723 AC-4, F1
      expect.soft(boardWrites).toContain('628')
      expect.soft(summary('628')).toContain('#628: done')
      expect.soft(summary('629')).toContain('#629: waiting — waiting for #627')

      held = false
      launched.length = 0
      lines.length = 0
      expect.soft(await batch()).toBe(0)
      expect
        .soft(launches())
        .toEqual([
          '627:pair-process-implement',
          '627:my-skill',
          '629:pair-process-implement',
          '629:my-skill',
        ])
      expect.soft(summary('628')).toContain('#628: skipped — workflow already complete')
    },
  )
})

describe('always autonomous (AC-12)', () => {
  it.each([[{}], [{ autonomous: true }]])(
    'passes the engine bypass arguments with or without --autonomous (%j)',
    async flags => {
      expect(await run(['quick'], OK, { engine: 'claude', ...flags })).toBe(0)

      expect(launched.map(one => one.autonomyArgs)).toEqual(
        Array(2).fill(['--permission-mode', 'bypassPermissions']),
      )
    },
  )
})

describe('a linear run (AC-1)', () => {
  it('keeps startup and individual step details out of normal output', async () => {
    expect(await run(['quick'])).toBe(0)
    expect(lines.join('\n')).not.toMatch(
      /pair run quick —|1\. implement —|Run dir:|Configuration:|Worktree:|implement: ok —/,
    )
    expect(lines).toContain('  Run: done — every step is ok.')
  })

  it('runs the steps in file order in the card worktree, prints each outcome, leaves every step ok', async () => {
    expect(await run(['quick'], OK, { verbose: true })).toBe(0)

    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
    expect(launched.map(one => one.cwd)).toEqual(Array(2).fill(join(project, 'worktrees/627')))
    expect(lines).toContain('  implement: ok — PR opened')
    expect(lines).toContain('  review: ok — approved')
    expect(lines).toContain('  Run: done — every step is ok.')
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('stops at the step that fails: exit 1, the reason printed and stored', async () => {
    const failing = () => fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate' })
    expect(await run(['quick'], { ...OK, 'pair-process-implement': failing })).toBe(1)

    expect(launched).toHaveLength(1)
    expect(lines).not.toContain('  implement: failed — gate red (quality-gate)')
    expect(lines).toContain(
      '  Run: failed at step implement — gate red (quality-gate). Fix it, then resume with: pair-cli run quick --card 627',
    )
    expect(states()).toEqual({ implement: 'failed', review: 'pending' })
    expect(
      JSON.parse(fs.readFileSync(join(runDir(), 'steps/implement/result.json'))),
    ).toMatchObject({ status: 'failed', reason: 'quality-gate' })
  })

  it.each([false, true])(
    'keeps multiline failure details for verbose output (%s)',
    async verbose => {
      const detail = 'test output one\ntest output two'
      const failure = () =>
        fenced({ status: 'failed', summary: 'gate red', reason: 'quality-gate', detail })
      expect(await run(['quick'], { ...OK, 'pair-process-implement': failure }, { verbose })).toBe(
        1,
      )
      expect(lines.join('\n').includes(detail)).toBe(verbose)
      expect(
        JSON.parse(fs.readFileSync(join(runDir(), 'steps/implement/result.json'))),
      ).toMatchObject({ detail })
    },
  )

  it('prints the engine with the level of the cascade that chose it', async () => {
    await run(['quick'], OK, { engine: 'codex', verbose: true })
    expect(lines.find(line => line.startsWith('  Engine: '))).toMatch(
      /^ {2}Engine: codex — .*\(from --engine\)$/,
    )
    expect(launched[0]?.promptText.split('\n')[0]).toBe('Run the pair-process-implement skill.')
  })
})

describe('validation before any launch (AC-2, AC-3)', () => {
  it.each([
    [
      'an unknown kind',
      QUICK.replace('kind: review', 'kind: deploy'),
      "quick.yaml:8: steps.review.kind: unknown kind 'deploy'",
    ],
    [
      'an unknown gate key',
      QUICK.replace('[quality-gate]', '[e2e]'),
      "quick.yaml:6: steps.implement.gates.0: unknown gate key 'e2e' — fix: use one of quality-gate",
    ],
    [
      'a skill that is not installed',
      QUICK.replace('kind: review', 'kind: review\n    skill: nowhere'),
      "quick.yaml:9: steps.review.skill: skill 'nowhere' is not installed",
    ],
  ])('refuses %s, naming file, line and fix, and launches nothing', async (_name, text, error) => {
    write('.pair/adoption/tech/workflows/quick.yaml', text)
    expect(await run(['quick'])).toBe(1)
    expect(lines.some(line => line.includes(error) && line.includes('— fix: '))).toBe(true)
    expect(lines).toContain('  Refused: 1 error(s); nothing was launched.')
    expect(launched).toEqual([])
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
  })

  // #674 AC-2, R764-02: the launcher changes directories before invoking any skill.
  it.each(['caller', 'worktree'])(
    'probes the execution directory when the skill exists only in the %s',
    async where => {
      const skill = 'local-notes'
      const dir = 'worktrees/627'
      const prefix = where === 'worktree' ? `${dir}/` : ''
      write(`${prefix}.claude/skills/${skill}/SKILL.md`, 'Notes skill')
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `version: 1\nname: quick\nsteps:\n  notes: { kind: generic, skill: ${skill} }\n`,
      )

      const exit = await run(
        ['quick'],
        {
          [skill]: () => fenced({ status: 'ok', summary: 'Notes' }),
        },
        {},
        {
          prepareWorktree: async () => {
            const path = join(project, dir)
            fs.mkdirSync(path, { recursive: true })
            return path
          },
        },
      )
      if (where === 'caller') {
        expect(exit).toBe(1)
        expect(lines.join('\n')).toContain(`steps.notes.skill: skill '${skill}' is not installed`)
        expect(launched).toEqual([])
        expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
      } else {
        expect(exit, lines.join('\n')).toBe(0)
        expect(launched.map(launch => launch.cwd)).toEqual([join(project, dir)])
      }
    },
  )

  it('--dry-run validates and prints the steps without launching or creating a run', async () => {
    expect(await run(['quick'], OK, { dryRun: true })).toBe(0)
    expect(lines).toContain('  1. implement — implement')
    expect(lines).toContain('  2. review — review')
    expect(lines).toContain('  Dry run: the workflow is valid; nothing was launched.')
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
  })

  it('R754-06: previews and invokes the installed default, keeping explicit names literal', async () => {
    write(
      'pair.config.json',
      JSON.stringify({
        asset_registries: { skills: { prefix: 'team', target_path: 'team/skills' } },
      }),
    )
    const skill = 'team-process-refine-story'
    write(`team/skills/${skill}/SKILL.md`, 'Refine a story.')
    write(`worktrees/627/team/skills/${skill}/SKILL.md`, 'Refine a story.')
    const file = '.pair/adoption/tech/workflows/quick.yaml'
    const definition =
      'version: 1\nname: quick\nsteps:\n  refine: { kind: refine-story, with: { mode: autonomous } }\n'
    write(
      file,
      definition.replace(
        'kind: refine-story',
        'kind: refine-story, skill: pair-process-refine-story',
      ),
    )
    expect(await run(['quick'], {}, { dryRun: true })).toBe(1)
    write(file, definition)
    expect(await run(['quick'], {}, { dryRun: true })).toBe(0)
    expect(lines.some(line => line.includes(`refine: refine-story skill=${skill}`))).toBe(true)
    await run(['quick'], {
      [skill]: () => fenced({ status: 'needs-decision', summary: 'Question' }),
    })
    expect(launched.map(one => skillOf(one.promptText))).toEqual([skill])
  })

  it('--dry-run refuses an invalid workflow', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', QUICK.replace('version: 1', 'version: 2'))
    expect(await run(['quick'], OK, { dryRun: true })).toBe(1)
    expect(
      lines.some(line => line.includes('quick.yaml:1: version: unknown value 2 — fix: use 1')),
    ).toBe(true)
  })
})

it.each([
  ['    timeout-minutes: 2\n', 120],
  ['', 7],
])(
  '#704 AC-1: uses the step timeout or falls back to the run cap (%s)',
  async (timeout, seconds) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('    kind: implement\n', `    kind: implement\n${timeout}`),
    )
    const limits: (number | undefined)[] = []
    const recordLimit = (input: SpawnIterationInput) => {
      limits.push(input.timeoutSeconds)
      return IMPLEMENTED
    }
    expect(
      await run(
        ['quick'],
        { ...OK, 'pair-process-implement': recordLimit },
        { iterationTimeout: '7' },
      ),
    ).toBe(0)
    expect(limits).toEqual([seconds])
  },
)

function replayEngine(input: SpawnIterationInput, stream: string) {
  const program = `require('node:fs').writeFileSync(1, ${JSON.stringify(stream)})`
  return spawnIteration({
    ...input,
    cwd: tmpdir(),
    engine: { ...input.engine, command: process.execPath, headlessArgs: ['-e', program, '--'] },
  })
}

async function finalizeCodex(
  input: SpawnIterationInput,
  message: string,
  {
    initialText = '',
    streamText,
    exitCode = 0,
    finalizationMs,
  }: {
    initialText?: string
    streamText?: string
    exitCode?: number | null
    finalizationMs?: number
  } = {},
) {
  const server = createServer(socket => socket.on('error', () => socket.destroy())).listen(
    0,
    '127.0.0.1',
  )
  try {
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    const connected = once(server, 'connection') as Promise<[Socket]>
    const program = `const fs = require('node:fs')
      const flag = process.argv.indexOf('--output-last-message')
      const output = fs.openSync(process.argv[flag + 1], 'w')
      fs.writeFileSync(output, ${JSON.stringify(initialText)})
      const exitCode = ${exitCode}
      const shutdown = require('node:net').connect(${port}, '127.0.0.1')
      shutdown.once('connect', () => {
        const text = ${JSON.stringify(streamText)}
        if (text !== undefined) {
          fs.writeFileSync(1, JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }) + '\\n')
        }
        fs.writeFileSync(1, '{"type":"turn.completed"}\\n')
      })
      shutdown.once('end', () => {
        fs.ftruncateSync(output, 0)
        fs.writeSync(output, ${JSON.stringify(message)}, 0, 'utf8')
        fs.closeSync(output)
        if (exitCode === null) setInterval(() => {}, 1000)
        else process.exitCode = exitCode
      })`
    let sawTerminal = false
    const result = await spawnIteration({
      ...input,
      cwd: tmpdir(),
      engine: { ...input.engine, command: process.execPath, headlessArgs: ['-e', program, '--'] },
      onEvent: event => {
        input.onEvent?.(event)
        if ((event as { type: string }).type !== 'turn.completed') return
        sawTerminal = true
        if (finalizationMs !== undefined)
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        // Release shutdown after the terminal event has been consumed.
        setImmediate(() => {
          if (finalizationMs !== undefined) {
            vi.advanceTimersByTime(finalizationMs)
            vi.useRealTimers()
          }
          void connected.then(([socket]) => socket.end())
        })
      },
    })
    expect(sawTerminal).toBe(true)
    return result
  } finally {
    server.close()
  }
}

it.each([
  { label: 'a fenced result' },
  {
    label: 'a fenced result after an unmatched brace',
    prose: 'Config contains an unmatched { brace.\n',
  },
  {
    label: 'a fenced result after status in stream prose',
    streamText: 'Earlier step reported {"status":"ok"}. Waiting for approval.',
  },
  {
    label: 'a fenced result after an incomplete stream result',
    streamText: fenced({ status: 'ok' }),
  },
  { label: 'a fenced result after six seconds of finalization', finalizationMs: 6000 },
])(
  '#704 F9: records $label from the Codex file without a retry (AC-2)',
  async ({ prose = '', streamText, finalizationMs }) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('    kind: implement', '    kind: implement\n    retries: 1'),
    )
    const result =
      prose + fenced({ status: 'blocked', summary: 'Waiting', reason: 'approval-required' })
    const runIteration = vi.fn((input: SpawnIterationInput) =>
      finalizeCodex(input, result, {
        ...(streamText !== undefined && { streamText }),
        ...(finalizationMs !== undefined && { finalizationMs }),
      }),
    )

    const exit = await run(
      ['quick'],
      OK,
      { engine: 'codex', iterationTimeout: '30' },
      { runIteration },
    )
    expect.soft(exit).toBe(0)
    const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
    expect.soft(state.steps['implement']).toMatchObject({
      state: 'blocked',
      reason: 'approval-required',
    })
    expect(runIteration).toHaveBeenCalledTimes(1)
  },
)

it('#704 F9: retains the valid Codex stream result when the file is malformed (AC-2)', async () => {
  const streamText = fenced({ status: 'blocked', summary: 'Waiting', reason: 'approval-required' })
  const runIteration = vi.fn((input: SpawnIterationInput) =>
    finalizeCodex(input, fenced({ summary: 'Missing status' }), { streamText }),
  )

  expect(await run(['quick'], OK, { engine: 'codex' }, { runIteration })).toBe(0)
  const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
  expect(state.steps['implement']).toMatchObject({ state: 'blocked', reason: 'approval-required' })
  expect(runIteration).toHaveBeenCalledTimes(1)
})

it('#704 F9: rejects a finalized result without status even if the earlier file was valid (AC-3)', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
  )
  const result = fenced({ summary: 'Missing status' })
  const runIteration = (input: SpawnIterationInput) =>
    finalizeCodex(input, result, {
      initialText: fenced({ status: 'blocked', summary: 'Stale', reason: 'stale-result' }),
      streamText: 'Earlier step reported {"status":"ok"}.',
    })

  const exit = await run(['quick'], OK, { engine: 'codex' }, { runIteration })
  const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
  expect.soft(state.steps['implement']).toMatchObject({
    state: 'failed',
    reason: 'invalid-result',
    attempts: [{ kind: 'invalid-result', detail: expect.stringMatching(/status/) }],
  })
  expect(exit).toBe(1)
})

it.each([
  { exitCode: 1, kind: 'crash' },
  { exitCode: null, kind: 'timeout' },
])(
  '#704 F9: records a $kind when Codex writes valid-looking text without a clean exit (AC-2)',
  async ({ exitCode, kind }) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
    )
    const result = fenced({
      status: 'blocked',
      summary: 'Not finalized',
      reason: 'approval-required',
    })
    const runIteration = (input: SpawnIterationInput) =>
      finalizeCodex(input, result, {
        initialText: result,
        streamText: 'Earlier step reported {"status":"ok"}.',
        exitCode,
      })

    const limits = kind === 'timeout' ? { iterationTimeout: '1' } : {}
    expect(await run(['quick'], OK, { engine: 'codex', ...limits }, { runIteration })).toBe(0)
    const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
    expect(state.steps['implement']).toMatchObject({
      state: 'blocked',
      reason: 'fault',
      attempts: [{ kind, exitCode }],
    })
  },
)

it.each([
  [
    'pi with endTurn',
    'pi',
    piSuccess as string,
    'CONTINUE-TOKEN: pair-loop --root 212 --iteration 5',
  ],
  [
    'pi with stop',
    'pi',
    (piSuccess as string).replace('"stopReason":"endTurn"', '"stopReason":"stop"'),
    'CONTINUE-TOKEN: pair-loop --root 212 --iteration 5',
  ],
  ['opencode', 'opencode', openCodeSuccess as string, 'LOOP RUN: stop reason nothing eligible'],
] as const)(
  '#704 F4: records the work result from %s without a retry (AC-2)',
  async (_label, engine, fixture, original) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('    kind: implement', '    kind: implement\n    retries: 1'),
    )
    const final = fenced({ status: 'blocked', summary: 'Waiting for the maintainer' })
    const stream = fixture.replace(JSON.stringify(original), () => JSON.stringify(final))
    const runIteration = vi.fn((input: SpawnIterationInput) => replayEngine(input, stream))

    expect(await run(['quick'], OK, { engine, approveProjectTrust: true }, { runIteration })).toBe(
      0,
    )
    expect(runIteration).toHaveBeenCalledTimes(1)
    expect(states()['implement']).toBe('blocked')
    expect(lines).toEqual(
      expect.arrayContaining([expect.stringContaining('Waiting for the maintainer')]),
    )
  },
)

it('#704 F7: OpenCode faults when only a tool-call step has text (AC-2, AC-3)', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
  )
  const events = (openCodeIntermediate as string).split('\n')
  const text = fenced({ status: 'blocked', summary: 'Intermediate', reason: 'intermediate-only' })
  events.splice(1, 0, JSON.stringify({ type: 'text', part: { type: 'text', text } }))
  const runIteration = (input: SpawnIterationInput) => replayEngine(input, events.join('\n'))

  expect(await run(['quick'], OK, { engine: 'opencode' }, { runIteration })).toBe(0)
  const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
  expect(state.steps['implement']).toMatchObject({
    state: 'blocked',
    reason: 'fault',
    attempts: [{ attempt: 1, kind: 'no-result' }],
  })
})

it.each([
  { subtype: 'success', attempts: 1, reason: 'approval-required' },
  { subtype: 'error_during_execution', attempts: 2, reason: 'fault' },
])('#704 F5: a $subtype terminal event uses the correct retry path (AC-2)', async row => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 1'),
  )
  const result = fenced({
    status: 'blocked',
    summary: 'pair-loop: HALT — approval required',
    reason: 'approval-required',
  })
  const stream = JSON.stringify({ type: 'result', subtype: row.subtype, result }) + '\n'
  const runIteration = vi.fn((input: SpawnIterationInput) => replayEngine(input, stream))

  expect(await run(['quick'], OK, {}, { runIteration })).toBe(0)
  expect(runIteration).toHaveBeenCalledTimes(row.attempts)
  const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
  expect(state.steps['implement']).toMatchObject({ state: 'blocked', reason: row.reason })
})

it.each([false, true])('#761: verbose=%s controls the live stderr tail', async verbose => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
  )
  const tty = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 })
  let output = ''
  tty.on('data', text => {
    output += String(text)
  })
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(tty as unknown as typeof process.stdout)

  expect(
    await run(
      ['quick'],
      OK,
      { verbose },
      {
        runIteration: async () => ({
          outcome: 'failed',
          detail: 'engine exited',
          process: { exitCode: 1, signal: null, elapsedMs: 42, stderrTail: ['Connection refused'] },
        }),
      },
    ),
  ).toBe(0)
  expect(output.includes('Process fault — implement attempt 1')).toBe(verbose)
  expect(output.includes('  stderr: Connection refused\n')).toBe(verbose)
})

it('#704 F8: telemetry keeps the watchdog limit and redacts stderr (AC-4)', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 0'),
  )
  const program = `require('node:fs').writeSync(2, 'synthetic-secret\\n'); setInterval(() => {}, 1000)`
  const runIteration = (input: SpawnIterationInput) =>
    spawnIteration({
      ...input,
      cwd: tmpdir(),
      engine: { ...input.engine, command: process.execPath, headlessArgs: ['-e', program, '--'] },
    })

  expect(
    await run(['quick'], OK, { telemetry: true, iterationTimeout: '1' }, { runIteration }),
  ).toBe(0)
  const [step] = fs.readFileSync(join(runDir(), 'telemetry.jsonl')).trim().split('\n')
  expect(JSON.parse(step!)).toMatchObject({
    step: 'implement',
    attempt: 1,
    diagnosis: {
      kind: 'timeout',
      detail: 'stalled: no terminal event within 1s — the engine was stopped',
      stderrTail: ['[redacted]'],
    },
  })
})

it.each(['complete', 'parked', 'failed'])(
  '#704 F17: headless %s opens recover a terminal fault before returning',
  async disposition => {
    const draft =
      '{ kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }'
    const steps =
      disposition === 'complete'
        ? `  draft: ${draft}`
        : `  rounds:\n    kind: loop\n    max: 1\n    until: draft\n    on-max: ${disposition === 'parked' ? 'escalate' : 'fail'}\n    steps:\n      draft: ${draft}`
    write('.pair/adoption/tech/workflows/quick.yaml', `version: 1\nname: quick\nsteps:\n${steps}\n`)
    const options = { telemetry: true, verbose: true }
    await run(['quick'], { 'pair-process-implement': () => undefined }, options)
    const ledger = join(runDir(), 'telemetry.jsonl')
    expect(fs.readFileSync(ledger)).toContain('"diagnosis"')
    await fs.unlink(ledger)
    lines.length = 0
    const count = launched.length
    await run(['quick'], { 'pair-process-implement': () => undefined }, options)
    expect(launched).toHaveLength(count)
    expect(lines.join('\n')).toContain(
      `Process fault — ${disposition === 'complete' ? 'draft' : 'rounds/draft round 1'} attempt 1 (crash)`,
    )
    const rows = fs
      .readFileSync(ledger)
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    expect(rows[0]).toMatchObject({
      type: 'step',
      host: 'pair-run',
      attempt: 1,
      diagnosis: { kind: 'crash' },
    })
    expect(rows.at(-1)).toMatchObject({
      type: 'run',
      status: disposition === 'complete' ? 'done' : disposition,
    })
  },
)

it.each(['saved origin', 'legacy origin', 'telemetry originally off', 'existing row'])(
  '#704 F18: recovers original settings for %s after project defaults change',
  async variant => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n',
    )
    const skills = { 'pair-process-implement': () => undefined }
    const ledger = join(runDir(), 'telemetry.jsonl')
    const path = join(runDir(), 'state.json')
    const read = () => JSON.parse(fs.readFileSync(ledger).split('\n')[0]!)
    expect(
      await run(['quick'], skills, {
        telemetry: variant !== 'telemetry originally off',
        engine: 'codex',
      }),
    ).toBe(0)
    if (variant !== 'telemetry originally off') {
      expect(read()).not.toHaveProperty('model')
      if (variant !== 'existing row') await fs.unlink(ledger)
    }
    if (variant === 'legacy origin') {
      const state = JSON.parse(fs.readFileSync(path))
      delete state.steps.draft.attempts[0].origin
      fs.writeFileSync(path, JSON.stringify(state))
    }
    write('pair.config.json', JSON.stringify({ run: { defaults: { model: 'later-model' } } }))
    const count = launched.length
    expect(await run(['quick'], skills, { telemetry: true, engine: 'pi' })).toBe(0)
    expect(launched).toHaveLength(count)
    expect(read().engine).toBe(variant === 'legacy origin' ? 'unknown' : 'codex')
    expect(read()).not.toHaveProperty('model')
    expect(read()).not.toHaveProperty('effort')
  },
)

it.each([
  ['opencode', undefined],
  ['pi', undefined],
  ['claude', 'high'],
  ['codex', 'high'],
] as const)(
  '#704 F19: %s records only the effort its launcher can send',
  async (engine, effort) => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      'version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n',
    )
    write(
      '.pair/adoption/tech/configurations/quick.yaml',
      `version: 1\nname: quick\ndefaults: { engine: ${engine}, effort: high }\n`,
    )
    const options = { telemetry: true, config: 'quick', approveProjectTrust: true }
    const skills = { 'pair-process-implement': () => undefined }
    const ledger = join(runDir(), 'telemetry.jsonl')
    const read = () => JSON.parse(fs.readFileSync(ledger).split('\n')[0]!)
    expect(await run(['quick'], skills, options)).toBe(0)
    const live = read()
    await fs.unlink(ledger)
    const launches = launched.length
    expect(await run(['quick'], skills, options)).toBe(0)
    expect(launched).toHaveLength(launches)
    expect([live.effort, read().effort]).toEqual([effort, effort])
  },
)

it('#704 F17: rechecks a completed run under lock before repairing its final telemetry', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    `version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n`,
  )
  const options = { telemetry: true }
  const skills = { 'pair-process-implement': () => undefined }
  await run(['quick'], skills, options)
  const ledger = join(runDir(), 'telemetry.jsonl')
  await fs.unlink(ledger)
  vi.mocked(acquireRunLock).mockImplementationOnce(() => {
    const path = join(runDir(), 'state.json')
    const saved = JSON.parse(fs.readFileSync(path))
    saved.steps.draft.state = 'running'
    fs.writeFileSync(path, JSON.stringify(saved))
    return { kind: 'acquired', release }
  })
  await run(['quick'], skills, options)
  expect(fs.existsSync(ledger)).toBe(false)
})

it('#704 F17: an overlapping restart can archive state before the telemetry lock is acquired', async () => {
  const options = { telemetry: true }
  await run(['quick'], OK, options)
  const ledger = join(runDir(), 'telemetry.jsonl')
  const state = join(runDir(), 'state.json')
  const exists = fs.existsSync.bind(fs)
  let locked = false
  vi.mocked(acquireRunLock).mockImplementationOnce(() => {
    locked = true
    return { kind: 'acquired', release }
  })
  vi.spyOn(fs, 'existsSync').mockImplementation(path => {
    if (path === ledger && !locked && exists(state)) fs.rmSync(state)
    return exists(path)
  })
  await expect(run(['quick'], OK, options)).resolves.toBe(0)
})

it('#704 F17: a refused backfill preserves the delivery outcome without an incomplete summary and retries on reopen', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    'version: 1\nname: quick\nsteps:\n  draft: { kind: generic, skill: pair-process-implement, retries: 0, escalate: { blocked: continue } }\n',
  )
  const options = { telemetry: true }
  const skills = { 'pair-process-implement': () => undefined }
  await run(['quick'], skills, options)
  const ledger = join(runDir(), 'telemetry.jsonl')
  await fs.unlink(ledger)
  const rename = fs.rename.bind(fs)
  let failed = false
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (!failed && to === ledger) {
      failed = true
      throw new Error('disk unavailable')
    }
    await rename(from, to)
  })
  expect(await run(['quick'], skills, options)).toBe(0)
  expect(failed).toBe(true)
  expect(fs.existsSync(ledger)).toBe(false)
  expect(lines.join('\n')).toContain('disk unavailable')
  expect(await run(['quick'], skills, options)).toBe(0)
  expect(
    fs
      .readFileSync(ledger)
      .trim()
      .split('\n')
      .map(line => JSON.parse(line)),
  ).toEqual([
    expect.objectContaining({ attempt: 1, diagnosis: expect.objectContaining({ kind: 'crash' }) }),
    expect.objectContaining({ type: 'run', status: 'done', steps: 1 }),
  ])
})

it('#704 AC-4: quick retries a killed agent and records both diagnoses', async () => {
  write(
    '.pair/adoption/tech/workflows/quick.yaml',
    QUICK.replace('    kind: implement', '    kind: implement\n    retries: 1'),
  )
  const killAgent = `const {writeSync} = require('node:fs')
    for (let i = 1; i <= 25; i++) writeSync(2, 'line ' + i + '\\n')
    process.kill(process.pid, 'SIGKILL')`
  const prompts: string[] = []
  const runIteration = async (input: SpawnIterationInput) => {
    prompts.push(input.promptText)
    return spawnIteration({
      ...input,
      cwd: tmpdir(),
      engine: { ...input.engine, command: process.execPath, headlessArgs: ['-e', killAgent, '--'] },
    })
  }

  expect(await run(['quick'], OK, { telemetry: true, verbose: true }, { runIteration })).toBe(0)
  expect(prompts).toEqual([prompts[0], prompts[0]])
  const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
  const diagnosis = {
    kind: 'crash',
    detail: expect.stringContaining('no terminal event'),
    exitCode: null,
    signal: 'SIGKILL',
    elapsedMs: expect.any(Number),
    stderrTail: Array.from({ length: 20 }, (_, i) => `line ${i + 6}`),
  }
  expect(state.steps['implement']).toMatchObject({
    state: 'blocked',
    reason: 'fault',
    attempts: [
      { attempt: 1, ...diagnosis },
      { attempt: 2, ...diagnosis },
    ],
  })
  const telemetry = fs.readFileSync(join(runDir(), 'telemetry.jsonl')).trim().split('\n')
  const safeDiagnosis = { ...diagnosis, stderrTail: Array.from({ length: 20 }, () => '[redacted]') }
  expect(telemetry.slice(0, 2).map(line => JSON.parse(line))).toEqual([
    expect.objectContaining({ step: 'implement', attempt: 1, diagnosis: safeDiagnosis }),
    expect.objectContaining({ step: 'implement', attempt: 2, diagnosis: safeDiagnosis }),
  ])
  expect(lines).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/Process fault — implement attempt 1 .*signal=SIGKILL/),
      expect.stringMatching(/Process fault — implement attempt 2 .*signal=SIGKILL/),
      '  stderr: line 25',
      expect.stringContaining('Run: parked at step implement'),
    ]),
  )
  expect(lines).not.toContain('  stderr: line 5')
})

describe('skill and options of a step (AC-4, AC-5)', () => {
  it('runs the skill named by `skill` with the options of `with`, then asks for the result of the kind', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace(
        'kind: review',
        'kind: generic\n    skill: my-skill\n    with:\n      depth: 2',
      ),
    )
    const mine = () => fenced({ status: 'ok', summary: 'noted' })
    expect(await run(['quick'], { ...OK, 'my-skill': mine })).toBe(0)

    const prompt = launched[1]?.promptText ?? ''
    expect(prompt.split('\n').slice(0, 2)).toEqual(['/my-skill', ''])
    expect(prompt).toContain('Options:\n- depth: 2')
    expect(prompt).toContain('Inputs:\n- card: 627\n- branch: feature/US-627-x\n- pr: 12')
    expect(prompt).toContain('End your turn with one JSON object in a fenced `json` block')
  })

  it.each([
    ['a final message with no JSON result', () => 'All done, PR #12 is open.', 'invalid-result'],
    ['an agent that died or timed out', () => undefined, 'no-result'],
  ])('fails the step on %s', async (_name, skill, reason) => {
    expect(await run(['quick'], { ...OK, 'pair-process-implement': skill })).toBe(1)
    expect(
      lines.some(
        line =>
          line.startsWith('  Run: failed at step implement — ') && line.includes(`(${reason}`),
      ),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'failed', review: 'pending' })
  })
})

describe('headless interactive steps (#696 AC-2)', () => {
  it('#703 AC-2: parks brainstorm and prints the session resume instruction', async () => {
    write('.claude/skills/pair-process-brainstorm/SKILL.md', 'Brainstorm.')
    write(
      '.pair/adoption/tech/workflows/discovery.yaml',
      `version: 1
name: discovery
steps:
  discover: { kind: brainstorm }
`,
    )
    expect(await run(['discovery'], {}, { runId: 'discovery-627' })).toBe(0)
    expect(launched).toHaveLength(0)
    expect(states('discovery-627')).toEqual({ discover: 'needs-decision' })
    expect(lines.join('\n')).toMatch(/parked at step discover/)
    expect(lines.join('\n')).toMatch(/resume[^\n]*pair-workflow-run[^\n]*\bdiscovery-627\b/i)
  })

  it.each([
    {
      scenario: 'after an ordinary step',
      before: '  implement: { kind: implement }\n',
      after: '  after: { kind: generic, skill: my-skill }\n',
      available: true,
      expectedLaunches: ['pair-process-implement'],
      expectedStates: { implement: 'ok', decision: 'needs-decision', after: 'pending' },
    },
    {
      scenario: 'without an agent executable',
      before: '',
      after: '',
      available: false,
      expectedLaunches: [],
      expectedStates: { decision: 'needs-decision' },
    },
  ])('parks $scenario and prints how to resume in a session', async test => {
    write(
      '.pair/adoption/tech/workflows/interactive-check.yaml',
      `version: 1
name: interactive-check
steps:
${test.before}  decision: { kind: generic, skill: my-skill, interactive: true }
${test.after}`,
    )
    const runId = 'session-check'
    const skills = { ...OK, 'my-skill': () => fenced({ status: 'ok', summary: 'finished' }) }
    const exit = await run(
      ['interactive-check'],
      skills,
      { runId },
      { engineAvailable: () => test.available },
    )
    const output = lines.join('\n')

    expect(exit, output).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual(test.expectedLaunches)
    expect(states(runId)).toEqual(test.expectedStates)
    expect(output).toMatch(/parked at step decision/)
    expect(output).toMatch(/resume[^\n]*pair-workflow-run[^\n]*\bsession-check\b/i)
  })
})

describe('engine session continuation (#698 AC-4)', () => {
  const priorSession = '7b673a11-e1f9-4614-ac03-37a02193cf1a'
  const handoff = 'The migration keeps the original column through the next release.'
  const first = fenced({
    status: 'ok',
    summary: 'PR opened',
    branch: 'feature/US-627-x',
    pr: 12,
    head: HEAD,
    handoff,
  })
  const state = (): RunStateFile => JSON.parse(fs.readFileSync(join(runDir(), 'state.json')))
  const resumeOf = (input: SpawnIterationInput) => {
    const args = buildEngineArgs(input)
    const index = args.indexOf('--resume')
    return index === -1 ? undefined : args[index + 1]
  }

  beforeEach(() => {
    write('.pair/adoption/tech/workflows/quick.yaml', `${QUICK}    context: resume\n`)
  })

  const resumeFailureTurns = new Map([
    ['lost session', null],
    ['lost session event', 0],
    ['execution error', 1],
  ])

  function failedResume(input: SpawnIterationInput, turns: number | null) {
    const diagnostic = `No conversation found with session ID: ${priorSession}`
    if (turns !== null) {
      input.onEvent?.({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        num_turns: turns,
        session_id: priorSession,
        errors: [diagnostic],
      })
    }
    return {
      outcome: 'failed' as const,
      detail: turns === null ? 'no terminal event' : 'error_during_execution',
      process: { exitCode: 1, signal: null, elapsedMs: 1, stderrTail: [diagnostic] },
    }
  }

  function transport(
    scenario:
      | 'available'
      | 'other engine'
      | 'unreported session'
      | 'lost session'
      | 'lost session event'
      | 'execution error',
  ) {
    return vi.fn<NonNullable<WorkflowHostDependencies['runIteration']>>(async input => {
      const turns = resumeFailureTurns.get(scenario)
      if (skillOf(input.promptText) === 'pair-process-implement') {
        if (scenario !== 'unreported session')
          input.onEvent?.({ type: 'system', subtype: 'init', session_id: priorSession })
        input.onEvent?.({ type: 'result', subtype: 'success', result: first })
      } else if (turns !== undefined && resumeOf(input) === priorSession) {
        return failedResume(input, turns)
      } else if (input.engine.id === 'codex') {
        input.onEvent?.({
          type: 'item.completed',
          item: { type: 'agent_message', text: REVIEWED },
        })
      } else {
        input.onEvent?.({ type: 'result', subtype: 'success', result: REVIEWED })
      }
      return { outcome: 'success', detail: 'terminal event: success' }
    })
  }

  function expectFallback() {
    expect(state().steps['review']).toMatchObject({
      state: 'ok',
      contextFallback: expect.stringMatching(/\S/),
    })
    expect(
      lines.filter(line => !line.includes('use context: handoff or accept the fallback')),
    ).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(?=.*\breview\b)(?=.*\bhandoff\b)/i)]),
    )
  }

  it('uses the preceding Claude session, keeps structured inputs and omits the handoff', async () => {
    const runIteration = transport('available')
    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(0)

    const inputs = runIteration.mock.calls.map(([input]) => input)
    expect(inputs.map(resumeOf)).toEqual([undefined, priorSession])
    expect(inputs[1]?.promptText).toContain('- pr: 12')
    expect(inputs[1]?.promptText).not.toContain(handoff)
    expect(state().steps['implement']).toMatchObject({ engine: 'claude', sessionId: priorSession })
    expect(state().steps['review']).not.toHaveProperty('contextFallback')
  })

  it.each(['other engine', 'unreported session', 'lost session', 'lost session event'] as const)(
    'prints and records the handoff fallback for %s',
    async scenario => {
      const options = scenario === 'other engine' ? { config: 'quick' } : { engine: 'claude' }
      if (scenario === 'other engine') {
        write(
          '.pair/adoption/tech/configurations/quick.yaml',
          'version: 1\nname: quick\ndefaults: { engine: claude }\nsteps: { review: { engine: codex } }\n',
        )
      }
      const runIteration = transport(scenario)
      expect(await run(['quick'], OK, options, { runIteration })).toBe(0)

      const inputs = runIteration.mock.calls.map(([input]) => input).slice(1)
      const attemptedResume = scenario === 'lost session' || scenario === 'lost session event'
      expect(inputs.map(resumeOf)).toEqual(
        attemptedResume ? [priorSession, undefined] : [undefined],
      )
      if (attemptedResume) expect(inputs[0]?.promptText).not.toContain(handoff)
      expect(inputs.at(-1)?.engine.id).toBe(scenario === 'other engine' ? 'codex' : 'claude')
      expect(inputs.at(-1)?.promptText).toContain(handoff)
      expectFallback()
    },
  )

  it('preserves a resume failure after Claude has started working', async () => {
    const runIteration = transport('execution error')
    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(1)

    expect(runIteration.mock.calls.map(([input]) => resumeOf(input))).toEqual([
      undefined,
      priorSession,
    ])
    expect(state().steps['review']).toMatchObject({ state: 'failed' })
    expect(state().steps['review']).not.toHaveProperty('contextFallback')
  })

  it('uses the handoff when a resume step interrupted during launch is run again', async () => {
    const runIteration = transport('available')
    await expect(
      run(
        ['quick'],
        OK,
        { engine: 'claude' },
        {
          runIteration: input => {
            if (skillOf(input.promptText) === 'pair-process-review') throw new Error('interrupted')
            return runIteration(input)
          },
        },
      ),
    ).rejects.toThrow('interrupted')
    expect(states()).toEqual({ implement: 'ok', review: 'running' })

    expect(await run(['quick'], OK, { engine: 'claude' }, { runIteration })).toBe(0)
    const inputs = runIteration.mock.calls.map(([input]) => input)
    expect(inputs.map(resumeOf)).toEqual([undefined, undefined])
    expect(inputs[1]?.promptText).toContain(handoff)
    expectFallback()
  })
})

describe('resume (AC-6)', () => {
  it('resumes at a failed step and skips the ok ones', async () => {
    const answers = [fenced({ status: 'failed', summary: 'one blocking finding' }), REVIEWED]
    const skills = { ...OK, 'pair-process-review': () => answers.shift() }
    expect(await run(['quick'], skills)).toBe(1)
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      'pair-process-review',
    ])
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('parks on needs-decision: exit 0, what is needed and the command that resumes', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'pick the migration order' })
    expect(await run(['quick'], { ...OK, 'pair-process-review': parked }, { runId: 'mine' })).toBe(
      0,
    )
    expect(lines).toContain(
      '  Run: parked at step review — it needs a person: pick the migration order. Resume with: pair-cli run quick --card 627 --run-id mine',
    )
    expect(states('mine')).toEqual({ implement: 'ok', review: 'needs-decision' })
  })

  it('runs again a step an interrupted launch left running', async () => {
    const crash = () => {
      throw new Error('the process died')
    }
    await expect(run(['quick'], { ...OK, 'pair-process-implement': crash })).rejects.toThrow(
      'the process died',
    )
    expect(states()).toEqual({ implement: 'running', review: 'pending' })

    expect(await run(['quick'])).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('leaves a complete run as it is, and starts it over with --restart', async () => {
    await run(['quick'])
    launched = []
    hostProcess.mockReset().mockResolvedValue(success())
    expect(await run(['quick'])).toBe(0)
    expect(launched).toEqual([])
    expect(lines).toContain(
      '  Run: already complete — nothing to do. Pass --restart to start over.',
    )

    expect(await run(['quick'], OK, { restart: true })).toBe(0)
    expect(launched).toHaveLength(2)
    expect(fs.existsSync(join(runDir(), 'archive'))).toBe(true)
  })
})

describe('workflow loops (#670)', () => {
  const loop = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
`
  const findings = [{ id: 'f', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }]
  const failedReview = fenced({
    status: 'failed',
    summary: 'gap',
    verdict: 'changes-requested',
    reviewedHead: HEAD,
    reportPath: '.pair/working/reviews/12/report.md',
    findings,
  })
  const fixed = fenced({
    status: 'ok',
    summary: 'fixed',
    head: HEAD,
    resolutions: [{ id: 'f', status: 'resolved', reason: 'fixed' }],
  })

  it('parks at max, requires more rounds, then finishes', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    let reviews = 0
    const skills = {
      ...OK,
      'pair-process-review': () => (++reviews === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    expect(await run(['quick'], skills)).toBe(0)
    expect(lines.join('\n')).not.toContain('last until:')
    expect(states()).toMatchObject({
      rounds: 'exhausted',
      'rounds/review': 'failed',
      'rounds/fix': 'ok',
    })
    launched = []
    hostProcess.mockReset().mockResolvedValue(success())
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched).toHaveLength(0)
    expect(await run(['quick'], skills, { moreRounds: '1' })).toBe(0)
    expect(states()).toMatchObject({ rounds: 'ok', 'rounds/review': 'ok' })
    expect(
      JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops.rounds.grants[0],
    ).toMatchObject({ rounds: 1 })
  })

  it('refreshes a blocked loop review on the same PR and round', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const head = 'b'.repeat(40)
    const blocked = fenced({
      status: 'blocked',
      summary: 'PR advanced before review',
      reason: 'head moved',
    })
    expect(await run(['quick'], { ...OK, 'pair-process-review': () => blocked })).toBe(0)
    hostProcess.mockImplementation(async (bin, args) => {
      if (bin === 'git') return success(args[0] === 'rev-parse' ? head : '')
      if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head }))
      return success('{}')
    })
    launched = []
    expect(
      await run(['quick'], {
        ...OK,
        'pair-process-review': () => blocked,
      }),
    ).toBe(0)
    expect(launched[0]?.promptText).toContain(head)
    expect(JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops.rounds.round).toBe(1)
  })

  it('requeues a moved loop review in the same batch without another round grant', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      const head = 'b'.repeat(40)
      hostProcess.mockImplementation(async (bin, args) => {
        if (bin === 'git') return success(args[0] === 'rev-parse' ? head : '')
        if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head }))
        return success('{}')
      })
      const reviews: string[] = []
      const skills = {
        ...OK,
        'pair-process-review': (input: { cwd: string; promptText: string }) => {
          if (basename(input.cwd) !== '627') return REVIEWED
          reviews.push(input.promptText)
          return reviews.length === 1
            ? fenced({
                status: 'blocked',
                summary: 'PR advanced before review',
                reason: 'head moved',
              })
            : REVIEWED.replace(HEAD, head)
        },
      }
      const readSelection = async () => ({
        cards: ['627', '628'].map(id => ({
          id,
          title: id,
          body: '',
          labels: [],
          boardState: null,
          closed: false,
          prerequisites: id === '628' ? ['627'] : [],
        })),
      })
      const batch = run(
        ['quick'],
        skills,
        { card: '627,628' },
        {
          readSelection,
          readResultFacts: async step => ({
            head: step.inputs['card'] === '627' && reviews.length > 1 ? head : HEAD,
          }),
        },
      )
      await vi.waitFor(() => expect(states()['rounds/review']).toBe('blocked'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await batch).toBe(0)
      expect(reviews).toHaveLength(2)
      expect(reviews[1]).toContain(head)
      expect(states()['rounds']).toBe('ok')
      const { round, grants } = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))).loops
        .rounds
      expect(round).toBe(1)
      expect(grants).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses the batch on exhausted engine credits and retries the same review after backoff', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      const runIteration = deps(OK).workflow.runIteration!
      let funded = false
      let creditFaults = 0
      const batch = run(
        ['quick'],
        OK,
        { card: '627,628' },
        {
          readSelection: async () => ({
            cards: ['627', '628'].map(id => ({
              id,
              title: id,
              body: '',
              labels: [],
              boardState: null,
              closed: false,
              prerequisites: id === '628' ? ['627'] : [],
            })),
          }),
          runIteration: async input => {
            if (!funded && skillOf(input.promptText) === 'pair-process-review') {
              creditFaults++
              return {
                outcome: 'failed',
                detail:
                  'terminal event: Your workspace is out of credits. Add credits to continue.',
                process: { exitCode: 1, signal: null, elapsedMs: 10, stderrTail: [] },
              }
            }
            return runIteration(input)
          },
        },
      )
      await vi.waitFor(() => expect(states()['rounds/review']).toBe('blocked'))
      await vi.advanceTimersByTimeAsync(240_000)
      expect(creditFaults).toBe(1)
      funded = true
      await vi.advanceTimersByTimeAsync(90_000)
      expect(await batch).toBe(0)
      const saved = JSON.parse(fs.readFileSync(join(runDir(), 'state.json'))) as RunStateFile
      expect(saved.loops?.['rounds']?.round).toBe(1)
      expect(saved.steps['rounds/review']?.attempts).toHaveLength(1)
      expect(states()['rounds/review']).toBe('ok')
    } finally {
      vi.useRealTimers()
    }
  })

  it('grants a round to the waiting batch and resumes it from the saved loop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      write('.pair/adoption/tech/workflows/quick.yaml', loop)
      const statSync = fs.statSync.bind(fs)
      const content = fs.readFileSync.bind(fs)
      vi.spyOn(fs, 'statSync').mockImplementation(path => ({
        ...statSync(path),
        ...(path.endsWith('/state.json') && { size: content(path).length }),
      }))
      let waiting = false
      vi.mocked(acquireRunLock).mockImplementation(dir => {
        if (!dir.endsWith('/batch-wait')) return { kind: 'acquired', release }
        if (waiting) return { kind: 'run-locked' }
        waiting = true
        return {
          kind: 'acquired',
          release: () => {
            waiting = false
          },
        }
      })
      let reviews = 0
      const skills = {
        ...OK,
        'pair-process-review': ({ cwd }: { cwd: string }) =>
          basename(cwd) === '627' && ++reviews === 1 ? failedReview : REVIEWED,
        'pair-process-fix': () => fixed,
      }
      const readSelection = async () => ({
        cards: ['627', '628'].map(id => ({
          id,
          title: id,
          body: '',
          labels: [],
          boardState: null,
          closed: false,
          prerequisites: id === '628' ? ['627'] : [],
        })),
      })
      const batch = run(['quick'], skills, { card: '627,628' }, { readSelection })
      await vi.waitFor(() => expect(waiting).toBe(true))
      const read = vi.spyOn(fs, 'readFileSync')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(read.mock.calls.some(([path]) => path.endsWith('/state.json'))).toBe(false)
      read.mockRestore()
      expect(reviews).toBe(1)
      expect(launched.some(launch => basename(launch.cwd) === '628')).toBe(false)
      expect(await run(['quick'], skills, { moreRounds: '1' })).toBe(0)
      expect(reviews).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(reviews).toBe(2)
      expect(await batch).toBe(0)
      expect(launched.some(launch => basename(launch.cwd) === '628')).toBe(true)
      expect(lines.join('\n')).not.toContain('Summary:')
      expect(waiting).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['escalate', 'fail'])(
    'reports exhaustion and the last until outcome on %s (#670-exhaustion-message)',
    async action => {
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        loop.replace('on-max: escalate', `on-max: ${action}`),
      )
      await run(
        ['quick'],
        {
          ...OK,
          'pair-process-review': () => failedReview,
          'pair-process-fix': () => fixed,
        },
        { verbose: true },
      )
      const output = lines.join('\n')
      expect(output).toContain('loop rounds reached 1 rounds')
      expect(output).toContain('gap')
      expect(output).toContain(action === 'escalate' ? '--more-rounds <n>' : '--restart')
    },
  )

  it('reports a later blocked step after a loop continues past exhaustion (#728 AC-6, AC-13)', async () => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      loop.replace('on-max: escalate', 'escalate: { exhausted: continue }') +
        `  fallback:
    kind: implement
    escalate: { blocked: stop }
  later: { kind: review }
`,
    )
    let implementations = 0
    const skills = {
      ...OK,
      'pair-process-implement': () =>
        ++implementations === 2
          ? fenced({ status: 'blocked', summary: 'registry unavailable', reason: 'expired token' })
          : IMPLEMENTED,
      'pair-process-review': () => (implementations === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    const exit = await run(['quick'], skills)
    expect(exit, lines.join('\n')).toBe(0)
    expect(states()).toMatchObject({ rounds: 'exhausted', fallback: 'blocked', later: 'pending' })
    const ending = lines.find(line => line.startsWith('  Run: '))
    expect(ending).toContain('parked at step fallback')
    expect(ending).toContain('registry unavailable (expired token)')
    expect(ending).not.toContain('--more-rounds')

    launched = []
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
    ])
    expect(states()).toMatchObject({ rounds: 'exhausted', fallback: 'ok', later: 'ok' })
  })

  it('applies a configuration max override to the loop id', async () => {
    write('.pair/adoption/tech/workflows/quick.yaml', loop)
    write(
      '.pair/adoption/tech/configurations/loop.yaml',
      'version: 1\nname: loop\ndefaults: { engine: claude }\nsteps: { rounds: { max: 1 } }\n',
    )
    let reviews = 0
    const skills = {
      ...OK,
      'pair-process-review': () => (++reviews === 1 ? failedReview : REVIEWED),
      'pair-process-fix': () => fixed,
    }
    expect(
      await run(['quick'], skills, {
        config: 'loop',
        configOverride: '{"steps":{"rounds":{"max":2}}}',
      }),
    ).toBe(0)
    const state = JSON.parse(fs.readFileSync(join(runDir(), 'state.json')))
    expect(state.loops.rounds).toMatchObject({ max: 2, round: 2 })
    expect(state.steps.rounds.state).toBe('ok')
  })
})

describe('the run directory (AC-7)', () => {
  it('holds the frozen workflow and the state, and keeps using the frozen copy when the file changes', async () => {
    const failing = () => fenced({ status: 'failed', summary: 'gate red' })
    await run(['quick'], { ...OK, 'pair-process-implement': failing })
    expect(fs.readFileSync(join(runDir(), 'workflow.yaml'))).toBe(QUICK)
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(true)

    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      QUICK.replace('  review:\n    kind: review\n', ''),
    )
    expect(await run(['quick'])).toBe(0)
    expect(
      lines.some(
        line => line.startsWith('  Warning: ') && line.includes('changed after this run started'),
      ),
    ).toBe(true)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
  })

  it('exits at once when another live process holds the run', async () => {
    vi.mocked(acquireRunLock).mockReturnValue({ kind: 'run-locked', pid: 42, host: 'worker' })
    expect(await run(['quick'])).toBe(1)
    expect(lines.some(line => line.startsWith('  run-locked: pid 42 on worker'))).toBe(true)
    expect(launched).toEqual([])
    expect(fs.existsSync(join(runDir(), 'state.json'))).toBe(false)
  })

  it('releases the lock when the run ends', async () => {
    await run(['quick'])
    expect(release).toHaveBeenCalled()
  })
})

describe('telemetry, switched by flag (US-697 AC-5)', () => {
  const telemetryFile = () => join(runDir(), 'telemetry.jsonl')

  it('--telemetry records every step and the closing record in the run directory', async () => {
    expect(await run(['quick'], OK, { telemetry: true })).toBe(0)
    const records = fs
      .readFileSync(telemetryFile())
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as unknown)
    expect(records).toMatchObject([
      { type: 'step', step: 'implement', host: 'pair-run', engine: 'claude', status: 'ok' },
      { type: 'step', step: 'review', host: 'pair-run', engine: 'claude', status: 'ok' },
      { type: 'run', run: 'quick-627', workflow: 'quick', card: '627', status: 'done', steps: 2 },
    ])
  })

  it('records the usage the engine stream reports, as measured (AC-1, AC-3)', async () => {
    // Claude's usage: fresh input is `input_tokens` plus the tokens written to the cache.
    const usage = {
      input_tokens: 100,
      cache_creation_input_tokens: 20,
      cache_read_input_tokens: 1000,
      output_tokens: 10,
    }
    const runIteration: WorkflowHostDependencies['runIteration'] = async input => {
      const result = skillOf(input.promptText) === 'pair-process-review' ? REVIEWED : IMPLEMENTED
      input.onEvent?.({ type: 'result', subtype: 'success', result, usage })
      return { outcome: 'success', detail: 'terminal event: success' }
    }
    expect(await run(['quick'], OK, { telemetry: true }, { runIteration })).toBe(0)
    const [implement] = fs
      .readFileSync(telemetryFile())
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as { tokens: unknown })
    expect(implement?.tokens).toEqual({
      read: { value: 120, source: 'measured' },
      cached: { value: 1000, source: 'measured' },
      written: { value: 10, source: 'measured' },
    })
  })

  // The run is named after its directory, whatever the platform (darwin, linux) reports.
  it.each(['darwin', 'linux'] as const)(
    'names the run after its directory on platform %s',
    async platform => {
      const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
      Object.defineProperty(process, 'platform', { ...real, value: platform })
      try {
        expect(await run(['quick'], OK, { telemetry: true, runId: 'second' })).toBe(0)
      } finally {
        Object.defineProperty(process, 'platform', real)
      }
      const [first] = fs.readFileSync(join(runDir('second'), 'telemetry.jsonl')).split('\n')
      expect(JSON.parse(first as string)).toMatchObject({ run: 'second', card: '627' })
    },
  )

  it.each([
    ['no flag', {}],
    ['--no-telemetry', { telemetry: false }],
  ])('writes no file with %s', async (_name, options) => {
    expect(await run(['quick'], OK, options)).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(fs.existsSync(telemetryFile())).toBe(false)
  })

  it('goes on when the file cannot be written, and says so once', async () => {
    fs.mkdirSync(telemetryFile(), { recursive: true })
    expect(await run(['quick'], OK, { telemetry: true })).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(lines.filter(line => line.includes('telemetry was not written'))).toHaveLength(1)
  })

  it('#728 AC-3 F8: migrates a completed closed card only when its run lock is available', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'waiting for a decision' })
    await run(['quick'], { ...OK, 'pair-process-review': parked }, { telemetry: true })
    await run(['quick'], OK, { telemetry: true })
    const file = telemetryFile()
    const current = fs.readFileSync(file)
    const legacy = current.replace('"status":"needs-decision"', '"status":"needs-human"')
    expect(legacy).not.toBe(current)
    fs.writeFileSync(file, legacy)
    const stateFile = join(runDir(), 'state.json')
    const state = fs.readFileSync(stateFile)
    const readCard = vi.fn(async () => 'closed' as const)
    launched.length = 0

    vi.mocked(acquireRunLock).mockReturnValueOnce({ kind: 'run-locked' })
    expect(await run(['quick'], OK, {}, { readCard })).toBe(0)
    expect(fs.readFileSync(file)).toBe(legacy)

    release.mockClear()
    vi.mocked(acquireRunLock).mockClear()
    const rename = vi.spyOn(fs, 'rename')
    expect(await run(['quick'], OK, {}, { readCard })).toBe(0)
    expect(rename).toHaveBeenCalledExactlyOnceWith(`${file}.tmp`, file)
    expect(vi.mocked(acquireRunLock)).toHaveBeenCalledExactlyOnceWith(runDir())
    expect(vi.mocked(acquireRunLock)).toHaveBeenCalledBefore(rename)
    expect(rename).toHaveBeenCalledBefore(release)
    expect(fs.readFileSync(file)).toBe(current)
    expect(fs.readFileSync(stateFile)).toBe(state)
    expect(readCard).not.toHaveBeenCalled()
    expect(launched).toHaveLength(0)
  })

  it('#728 AC-3 F3: resumes with unwritable legacy telemetry and warns once', async () => {
    const parked = () => fenced({ status: 'needs-decision', summary: 'waiting for a decision' })
    const options = { telemetry: true }
    expect(await run(['quick'], { ...OK, 'pair-process-review': parked }, options)).toBe(0)
    const file = telemetryFile()
    const current = fs.readFileSync(file)
    const legacy = current.replace('"status":"needs-decision"', '"status":"needs-human"')
    fs.writeFileSync(file, legacy)
    const writeFile = fs.writeFile.bind(fs)
    const deny = vi.spyOn(fs, 'writeFile').mockImplementation(async (path, content) => {
      if (path === `${file}.tmp`) throw new Error('EACCES: telemetry replacement')
      await writeFile(path, content)
    })

    expect(await run(['quick'], OK, options)).toBe(0)
    expect(states()).toEqual({ implement: 'ok', review: 'ok' })
    expect(lines.filter(line => line.includes('EACCES: telemetry replacement'))).toHaveLength(1)
    expect(fs.readFileSync(file)).toBe(legacy)

    deny.mockRestore()
    expect(await run(['quick'], OK, options, { readCard: async () => 'closed' })).toBe(0)
    expect(fs.readFileSync(file)).toBe(current)
  })

  it('#728 AC-3 F5: preserves state and telemetry modes under umask 077', async () => {
    const dir = disk.mkdtempSync(join(tmpdir(), 'pair-legacy-run-'))
    const text = `version: 1
name: quick
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 2
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
`
    const statePath = join(dir, 'state.json')
    const telemetryPath = join(dir, 'telemetry.jsonl')
    const state = {
      schemaVersion: 1,
      workflow: { name: 'quick', hash: hashOf(text) },
      card: '627',
      steps: { implement: { state: 'ok' }, rounds: { state: 'needs-human' } },
      loops: { rounds: { round: 2, max: 2, exhausted: true } },
    }
    const telemetry = { schema: 2, type: 'step', step: 'review', status: 'needs-human' }
    const previousUmask = process.umask(0o077)
    try {
      disk.writeFileSync(join(dir, 'workflow.yaml'), text)
      disk.writeFileSync(statePath, JSON.stringify(state))
      disk.writeFileSync(telemetryPath, `${JSON.stringify(telemetry)}\n`)
      for (const path of [statePath, telemetryPath]) disk.chmodSync(path, 0o640)

      const started = await start(
        { dir, files: disk },
        { text, file: 'quick.yaml' },
        { card: '627' },
      )
      expect(started).toEqual({ status: 'parked', warnings: [] })
      expect(JSON.parse(disk.readFileSync(statePath))).toMatchObject({
        steps: { rounds: { state: 'needs-decision' } },
      })
      expect(JSON.parse(disk.readFileSync(telemetryPath))).toEqual({
        ...telemetry,
        status: 'needs-decision',
      })
      expect([statePath, telemetryPath].map(path => disk.statSync(path).mode & 0o777)).toEqual([
        0o640, 0o640,
      ])
    } finally {
      process.umask(previousUmask)
      disk.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('refusals before any launch (design §8)', () => {
  it.each([
    ['a card the tracker does not have', 'missing', 'card-not-found: card 627'],
    ['a closed card', 'closed', 'card-closed: card 627 is closed'],
  ] as const)('refuses %s', async (_name, card, message) => {
    await expect(run(['quick'], OK, {}, { readCard: async () => card })).rejects.toThrow(message)
    expect(launched).toEqual([])
    expect(fs.existsSync(runDir())).toBe(false)
  })

  it('refuses when the engine is not installed', async () => {
    await expect(run(['quick'], OK, {}, { engineAvailable: () => false })).rejects.toThrow(
      "Engine 'claude' is not installed or not on PATH",
    )
    expect(launched).toEqual([])
  })

  it('refuses a workflow that is neither a file nor a known name', async () => {
    await expect(run(['nowhere'])).rejects.toThrow(
      "workflow-not-found: 'nowhere' is neither a workflow file nor a workflow name",
    )
  })
})

describe('workflow resolution (design §7)', () => {
  it('takes the argument as a path when it is an existing file', async () => {
    write('flows/quick.yaml', QUICK.replace('  review:\n    kind: review\n', ''))
    expect(await run(['flows/quick.yaml'])).toBe(0)
    expect(launched).toHaveLength(1)
    expect(states()).toEqual({ implement: 'ok' })
  })

  it('falls back to the portable Quick when there is no adopted copy', async () => {
    fs.rmSync(join(project, '.pair/adoption/tech/workflows'), { recursive: true, force: true })
    expect(await run(['quick'], OK, { dryRun: true })).toBe(0)
    expect(lines.some(line => line.includes('/workflow-examples/quick.yaml'))).toBe(true)
    expect(lines.join('\n')).not.toContain('target:pr')
  })
})

describe('quick: implement, review, fix (#708 AC-8)', () => {
  const FIXED = fenced({ status: 'ok', summary: 'fixed', head: HEAD, resolutions: [] })
  const CHANGES = fenced({
    status: 'failed',
    summary: '1 blocking',
    reason: 'blocking-findings',
    verdict: 'changes-requested',
    reviewedHead: HEAD,
    reportPath: '.pair/working/reviews/12/report.md',
    findings: [{ id: 'F1', severity: 'Major', title: 't', blocking: true, origin: 'new' }],
  })
  const quick = () =>
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `${QUICK.replace('kind: review', 'kind: review\n    on-failed: continue')}  fix:\n    kind: fix\n`,
    )

  it.each([
    ['approves', REVIEWED],
    ['finds a blocking finding', CHANGES],
  ])('runs the three steps in order when the review %s', async (_name, review) => {
    quick()
    const skills = { ...OK, 'pair-process-review': () => review, 'pair-process-fix': () => FIXED }
    expect(await run(['quick'], skills)).toBe(0)
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      'pair-process-fix',
    ])
  })
})

it.each(['top-level', 'loop'] as const)(
  'answers the stopped %s approval after continuing an earlier one (R747-04)',
  async placement => {
    const prefix = `version: 1
name: approvals
steps:
  advisory: { kind: approval, escalate: { needs-decision: { do: continue, comment: Advisory } } }
`
    const blocking =
      placement === 'loop'
        ? `  round:
    kind: loop
    until: required
    max: 1
    on-max: fail
    steps:
      required: { kind: approval }
`
        : '  required: { kind: approval }\n'
    const file = '.pair/adoption/tech/workflows/approvals.yaml'
    write(file, prefix + blocking)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const answer = vi.fn((data: Record<string, unknown>) =>
      data['flag'] ? [{ ...(data['flag'] as object), login: 'maintainer', channel: 'flag' }] : [],
    )
    hostProcess.mockImplementation(async (_bin, args) => {
      const [, action, , raw] = args
      if (action === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
      if (action === 'approval-answers')
        return success(JSON.stringify(answer(JSON.parse(raw ?? '{}'))))
      return success('{}')
    })
    const required = placement === 'loop' ? 'round/required' : 'required'
    const id = 'approvals-627'
    expect(await run(['approvals'])).toBe(0)
    expect(states(id)).toMatchObject({ advisory: 'needs-decision', [required]: 'needs-decision' })

    // Resuming uses the frozen policy from the first invocation.
    write(file, prefix.replace(/advisory: .*/, 'advisory: { kind: approval }') + blocking)
    expect(await run(['approvals'], OK, { approve: '627' }), lines.join('\n')).toBe(0)
    expect(states(id)).toMatchObject({ advisory: 'needs-decision', [required]: 'ok' })
    expect(answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        flag: expect.objectContaining({ verdict: 'approved' }),
      }),
    )
  },
)

it('#701 F-16 resumes the emitted batch command and releases the dependent', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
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
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', restart: true }, ['approvals']),
    fs,
    deps(OK, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command).toBe('pair-cli run approvals --root 1 --cwd /project')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[4]!, cwd: words[6]! }, [words[2]!]),
    fs,
    deps(OK, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-20 finishes an approval-only batch with dependency reads', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers') return success('[]')
    return success('{}')
  })
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ['9', '10'].map(id => ({
      id,
      title: id,
      body: '',
      labels: [],
      status: 'Ready',
      boardState: 'Ready',
      closed: false,
      prerequisites: id === '10' ? ['9'] : [],
    })),
    readDependencies: async ids => ids.map(id => ({ id, prerequisites: id === '10' ? ['9'] : [] })),
    readClosed: async () => [],
    readMerged: async () => [],
  })
  vi.useFakeTimers()
  try {
    const running = handleRunCommand(
      parseRunCommand({ cwd: project, root: '1' }, ['approvals']),
      fs,
      deps(OK, { readSelection }),
    )
    let finished = false
    void running.then(() => {
      finished = true
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(finished).toBe(true)
    expect(lines.join('\n')).toContain('1 cards waiting for the approval of #9')
    expect(lines.join('\n')).toContain('pair-cli run approvals --root 1')
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('#701 F-19 omits a consumed rounds grant on approval resume', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  implement: { kind: implement }
  rounds:
    kind: loop
    until: review
    max: 1
    on-max: escalate
    steps:
      review: { kind: review }
      fix: { kind: fix }
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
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
  let reviews = 0
  const skills = {
    ...OK,
    'pair-process-review': () =>
      ++reviews === 1
        ? fenced({
            status: 'failed',
            summary: 'gap',
            verdict: 'changes-requested',
            reviewedHead: HEAD,
            findings: [{ id: 'f', severity: 'Major', title: 'gap', blocking: true, origin: 'new' }],
          })
        : REVIEWED,
    'pair-process-fix': () =>
      fenced({
        status: 'ok',
        summary: 'fixed',
        head: HEAD,
        resolutions: [{ id: 'f', status: 'resolved', reason: 'fixed' }],
      }),
  }
  await handleRunCommand(
    parseRunCommand({ cwd: project, card: '9' }, ['approvals']),
    fs,
    deps(skills, { readSelection }),
  )
  lines.length = 0
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', moreRounds: '1' }, ['approvals']),
    fs,
    deps(skills, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command, lines.join('\n')).toBe('pair-cli run approvals --root 1 --cwd /project')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[4]!, cwd: words[6]! }, [words[2]!]),
    fs,
    deps(skills, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-18 resumes a dash-prefixed workflow path', async () => {
  write(
    '-folder/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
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
  await handleRunCommand(
    parseRunCommand({ cwd: project, root: '1', restart: true }, ['-folder/approvals.yaml']),
    fs,
    deps(OK, { readSelection }),
  )
  const command = lines.find(line => line.trim().startsWith('pair-cli run '))?.trim()
  expect(command).toBe('pair-cli run --root 1 --cwd /project -- -folder/approvals.yaml')
  status = 'Review'
  const words = command!.split(' ')
  await handleRunCommand(
    parseRunCommand({ root: words[3]!, cwd: words[5]! }, [words[7]!]),
    fs,
    deps(OK, { readSelection }),
  )
  expect(states('approvals-9')['approval']).toBe('ok')
  expect(states('approvals-10')['approval']).toBe('needs-decision')
})

it('#701 F-10 answers a parked approval after the card enters Review', async () => {
  write(
    '.pair/adoption/tech/workflows/approvals.yaml',
    `version: 1
name: approvals
select: { filter: { status: [Ready] } }
steps:
  approval: { kind: approval }
`,
  )
  write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    if (args[1] === 'approval-target') return success(JSON.stringify({ pr: 12, head: HEAD }))
    if (args[1] === 'approval-answers')
      return success(
        JSON.stringify([{ verdict: 'approved', login: 'maintainer', channel: 'flag' }]),
      )
    return success('{}')
  })
  let status = 'Ready'
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: [
      {
        id: '627',
        title: 'Story',
        body: '',
        labels: [],
        assignees: [],
        status,
        boardState: status,
        closed: false,
        prerequisites: [],
      },
    ],
  })
  expect(await run(['approvals'], OK, {}, { readSelection })).toBe(0)
  expect(states('approvals-627')).toMatchObject({ approval: 'needs-decision' })
  status = 'Review'
  expect(await run(['approvals'], OK, {}, { readSelection })).toBe(0)
  expect(states('approvals-627')).toMatchObject({ approval: 'ok' })
})

it.each([
  'unchanged',
  'moved',
  'returned',
  'gate',
  'parked',
  'answer-race',
  'dirty',
  'divergent',
  'fix',
  'no-route',
] as const)(
  'replays only a changed review boundary (%s, 726-ac4-head-move-resume)',
  async scenario => {
    const moved = scenario !== 'unchanged'
    const newHead = scenario === 'returned' ? HEAD : 'b'.repeat(40)
    const fixedHead = 'c'.repeat(40)
    let currentHead = HEAD
    let localHead = HEAD
    let obstacle: string | undefined
    let moveAt = scenario === 'gate' ? 'head' : undefined
    let notices = 0
    let gates = 0
    const delivery = '.pair/adoption/tech/workflows/delivery.yaml'
    const definition = deliveryDefinition as string
    write(
      delivery,
      scenario === 'no-route' ? definition.replace(/^ {4}on-resume:.*\n/gm, '') : definition,
    )
    write(
      '.pair/adoption/tech/way-of-working.md',
      `### Custom Gate Registry

| Order | Key | Gate | Command | Scope Key | Target | Required | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | adopted | PR gate | \`check-pr\` | quality | pr | Yes | Project gate |
`,
    )
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Fixture host bridge\n')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write('.claude/skills/pair-capability-align-pr/SKILL.md', '# Align')
    const moveFailure = { status: 'failed', reason: 'head-moved', summary: 'PR head moved' }
    const respond = (action: string | undefined, data: { flag?: object; head?: string }) => {
      switch (action) {
        case 'base-update':
          return 'current'
        case 'ci':
          return 'green'
        case 'head':
          return currentHead
        case 'approval-target':
          return { pr: 12, head: currentHead }
        case 'approval-notice':
          notices++
          return {}
        case 'approval-answers':
          return data.flag ? [{ ...data.flag, login: 'maintainer', channel: 'flag' }] : []
        case 'merge':
          if (data.head !== currentHead) return moveFailure
          expect(data).toMatchObject({ head: currentHead, approvedBy: 'maintainer', pr: 12 })
          return { status: 'ok', summary: 'Merged and closed', merged: true, mergeCommit: HEAD }
        default:
          throw new Error('Unknown action ' + action)
      }
    }
    const git = (args: readonly string[]) => {
      if (args[0] === 'status') return success(obstacle === 'dirty' ? '?? local-work' : '')
      if (args[0] === 'rev-parse')
        return success(args.includes('FETCH_HEAD') ? currentHead : localHead)
      if (args[0] === 'symbolic-ref') return success('refs/heads/feature/US-627-x')
      if (args[0] === 'merge-base')
        return { ...success(), status: obstacle === 'divergent' ? 1 : 0 }
      if (args[0] === 'merge') {
        expect(args).toEqual(['merge', '--ff-only', currentHead])
        expect(obstacle).toBeUndefined()
        localHead = currentHead
      }
      return success()
    }
    hostProcess.mockImplementation(async (bin, args, cwd) => {
      if (bin === 'sh') {
        expect(args).toEqual(['-c', 'check-pr'])
        expect(cwd).toBe(join(project, 'worktrees/627'))
        gates++
        return success()
      }
      if (bin === 'git') return git(args)
      expect(bin).toBe(process.execPath)
      if (args[1] === 'workflow-cards')
        return success(
          JSON.stringify({
            cards: [
              {
                id: '627',
                title: 'Story',
                body: '',
                labels: [],
                assignees: [],
                boardState: 'Ready',
                closed: false,
              },
            ],
          }),
        )
      const [, action, card, raw] = args
      expect(card).toBe('627')
      if (action === moveAt) {
        currentHead = newHead
        moveAt = undefined
        if (action === 'merge') return success(JSON.stringify(moveFailure))
        if (action === 'approval-answers') return success(JSON.stringify({ reason: 'head-moved' }))
      }
      return success(JSON.stringify(respond(action, JSON.parse(raw ?? '{}'))))
    })

    const runUntilHeadChanges = async () => {
      expect(await run(['delivery']), lines.join('\n')).toBe(scenario === 'gate' ? 1 : 0)
      if (scenario === 'gate') {
        expect(states('delivery-627')).toMatchObject({ gate: 'failed', approval: 'pending' })
        expect(notices).toBe(0)
      } else {
        expect(gates).toBe(1)
        expect(states('delivery-627')).toMatchObject({
          gate: 'ok',
          approval: 'needs-decision',
          merge: 'pending',
        })
        expect(await run(['delivery'])).toBe(0)
        expect(notices).toBe(1)
        if (moved) {
          moveAt =
            new Map([
              ['parked', 'approval-target'],
              ['answer-race', 'approval-answers'],
            ]).get(scenario) ?? 'merge'
          expect(await run(['delivery'], OK, { approve: '627' })).toBe(1)
          expect(notices).toBe(1)
          if (scenario === 'dirty' || scenario === 'divergent') obstacle = scenario
        }
      }
    }
    await runUntilHeadChanges()
    if (scenario === 'no-route') {
      expect(await run(['delivery'])).toBe(1)
      expect(launched.map(one => skillOf(one.promptText))).toEqual([
        'pair-process-implement',
        'pair-process-review',
      ])
      return
    }
    const replayReview = async () => {
      const reviewInputs: string[] = []
      const fixInputs: string[] = []
      const recheck = {
        ...OK,
        'pair-process-review': (input: SpawnIterationInput) => {
          reviewInputs.push(input.promptText)
          return scenario === 'fix' && currentHead === newHead
            ? fenced({
                status: 'failed',
                summary: 'Replacement needs a fix',
                reason: 'blocking-findings',
                verdict: 'changes-requested',
                reviewedHead: newHead,
                reportPath: `.pair/working/reviews/12/${newHead}.md`,
                findings: [
                  {
                    id: 'F1',
                    severity: 'Major',
                    title: 'Regression',
                    blocking: true,
                    origin: 'new',
                  },
                ],
              })
            : REVIEWED.replaceAll(HEAD, currentHead)
        },
        'pair-process-fix': (input: SpawnIterationInput) => {
          fixInputs.push(input.promptText)
          localHead = fixedHead
          currentHead = fixedHead
          return fenced({ status: 'ok', summary: 'Fixed', head: fixedHead, resolutions: [] })
        },
      }
      if (obstacle !== undefined) {
        await expect(run(['delivery'], recheck)).rejects.toThrow('replay-worktree')
        expect(reviewInputs).toHaveLength(0)
        expect(localHead).toBe(HEAD)
        obstacle = undefined
      }
      expect(await run(['delivery'], recheck), lines.join('\n')).toBe(0)
      expect(reviewInputs).toHaveLength(scenario === 'fix' ? 2 : 1)
      expect(reviewInputs[0]).toContain(newHead)
      if (scenario === 'fix') {
        expect(fixInputs).toHaveLength(1)
        expect(fixInputs[0]).toContain(`- head: ${newHead}`)
        expect(fixInputs[0]).toContain('F1')
        expect(fixInputs[0]).toContain(`.pair/working/reviews/12/${newHead}.md`)
        expect(reviewInputs[1]).toContain(fixedHead)
      }
      expect(states('delivery-627')).toMatchObject({
        gate: 'ok',
        approval: 'needs-decision',
        merge: 'pending',
      })
      expect(notices).toBe(scenario === 'gate' ? 1 : 2)
    }
    if (moved) await replayReview()
    expect(await run(['delivery'], OK, { approve: '627' })).toBe(0)
    expect(states('delivery-627')).toMatchObject({ gate: 'ok', approval: 'ok', merge: 'ok' })
    for (const review of launched.filter(one => skillOf(one.promptText) === 'pair-process-review'))
      expect(review.promptText).toContain('- publication: first-and-approved')
    expect(launched.map(one => skillOf(one.promptText))).toEqual([
      'pair-process-implement',
      'pair-process-review',
      ...(moved ? ['pair-process-review'] : []),
      ...(scenario === 'fix' ? ['pair-process-fix', 'pair-process-review'] : []),
    ])
  },
)

it.each([true, false])(
  'resumes only unfinished closure on its already-merged PR (matching=%s, #726 AC-4)',
  async matches => {
    const file = '.pair/adoption/tech/workflows/closure.yaml'
    const text = `version: 1
name: closure
steps:
  implement: { kind: implement, retries: 1 }
  late: { kind: generic, skill: my-skill, when: { status: [Done] } }
  review: { kind: review }
  gate: { kind: gate, with: { checks: [head-unchanged] } }
  approval: { kind: approval }
  merge: { kind: merge, when: { status: [Review] } }
`
    write(file, text)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Cycle')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    const dir = runDir('closure-627')
    await start({ files: fs, dir }, { file, text }, { card: '627' })
    const path = join(dir, 'state.json')
    const state = JSON.parse(fs.readFileSync(path))
    state.steps = {
      implement: {
        state: 'ok',
        executions: 2,
        attempts: [
          {
            attempt: 1,
            kind: 'crash',
            detail: 'Connection refused',
            elapsedMs: 12,
            exitCode: 1,
            signal: null,
            stderrTail: [],
            origin: { host: 'pair-run', engine: 'codex' },
          },
        ],
        outputs: { pr: 12, head: HEAD },
      },
      late: { state: 'skipped' },
      review: { state: 'ok', outputs: { reviewedHead: HEAD } },
      gate: { state: 'ok', outputs: { gatedHead: HEAD } },
      approval: {
        state: 'ok',
        outputs: { approvedPr: 12, approvedHead: HEAD, approvedBy: 'maintainer' },
      },
      merge: {
        state: 'failed',
        reason: 'cascade-incomplete',
        outputs: { merged: true, mergeCommit: HEAD },
      },
    }
    fs.writeFileSync(path, JSON.stringify(state))
    const actions: string[] = []
    hostProcess.mockImplementation(async (_, args) => {
      const [, action, , raw] = args
      actions.push(String(action))
      const data = JSON.parse(raw ?? '{}')
      if (action === 'merge-resume')
        return success(
          JSON.stringify(matches && (raw === undefined || (data.pr === 12 && data.head === HEAD))),
        )
      expect(action).toBe('merge')
      expect(data).toMatchObject({ pr: 12, head: HEAD, closureOnly: true })
      return success(
        JSON.stringify({ status: 'ok', summary: 'Closed', merged: true, mergeCommit: HEAD }),
      )
    })
    const resumed = run(['closure'], {}, { telemetry: true }, { readCard: async () => 'closed' })
    if (matches) {
      expect(await resumed).toBe(0)
      expect(states('closure-627')).toMatchObject({ late: 'skipped', merge: 'ok' })
      expect(actions.filter(action => action === 'merge')).toHaveLength(1)
      expect(lines.join('\n')).not.toContain('Process fault — implement attempt 1 (crash)')
      expect(fs.readFileSync(join(dir, 'telemetry.jsonl'))).toContain('"diagnosis"')
    } else {
      await expect(resumed).rejects.toThrow('card-closed')
      expect(actions).not.toContain('merge')
    }
    expect(launched).toEqual([])
  },
)

// #752 AC2, AC3, AC5, AC7: exercise the shipped delivery through the CLI host.
describe('delivery alignment host contract (#752)', () => {
  const nextHead = 'b'.repeat(40)
  const baseSha = 'c'.repeat(40)
  const ref = 'refs/heads/feature/US-627-x'
  const baseRef = 'refs/heads/main'

  const setup = (envelope: Record<string, unknown>, publish = false, finalHead = nextHead) => {
    const definition = disk.readFileSync(
      join(process.cwd(), '../../.pair/adoption/tech/workflows/delivery.yaml'),
    )
    write('.pair/adoption/tech/workflows/delivery.yaml', definition)
    write('.claude/skills/pair-capability-workflow/SKILL.md', '# Host bridge')
    write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
    write('.claude/skills/pair-capability-align-pr/SKILL.md', '# Align')
    write(
      '.pair/adoption/tech/way-of-working.md',
      `### Custom Gate Registry

| Order | Key | Gate | Command | Scope Key | Target | Required | Description |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | adopted | PR gate | \`check-pr\` | quality | pr | Yes | Project gate |
`,
    )
    let head = HEAD
    const calls: { action: string; data: Record<string, unknown> }[] = []
    hostProcess.mockImplementation(async (bin, args) => {
      if (bin === 'sh') return success()
      if (bin === 'git') return success(args[0] === 'status' ? '' : head)
      if (args[1] === 'workflow-cards')
        return success(
          JSON.stringify({
            cards: [
              {
                id: '627',
                title: 'Align a stale PR',
                body: '',
                labels: [],
                boardState: 'Ready',
                closed: false,
              },
            ],
          }),
        )

      const [, action, , raw] = args
      const data = JSON.parse(raw ?? '{}') as Record<string, unknown>
      calls.push({ action: String(action), data })
      const result: Record<string, unknown> = {
        head,
        ci: 'green',
        'base-update': head === finalHead ? 'current' : 'required',
        'approval-target': { pr: 12, head },
        'approval-notice': {},
        'approval-answers': data['flag']
          ? [{ ...(data['flag'] as object), login: 'maintainer', channel: 'flag' }]
          : [],
        merge: { status: 'ok', summary: 'merged', merged: true, mergeCommit: head },
        'pr-alignment': { pr: 12, ref, expectedHead: head, baseRef, baseSha, remote: 'origin' },
      }
      return success(JSON.stringify(result[String(action)] ?? {}))
    })
    const skills = {
      ...OK,
      'pair-process-review': () => REVIEWED.replaceAll(HEAD, head),
      'pair-capability-align-pr': () => {
        if (publish) head = nextHead
        return fenced(envelope)
      },
    }
    return {
      calls,
      skills,
      setHead: (value: string) => {
        head = value
      },
    }
  }

  it('passes authoritative refs and SHAs to alignment and revalidates the published head before merge', async () => {
    const { skills, calls } = setup(
      {
        status: 'ok',
        summary: 'published',
        result: 'updated',
        handoff: JSON.stringify({ status: 'updated', oldHead: HEAD, newHead: nextHead, baseSha }),
      },
      true,
    )
    expect(await run(['delivery'], skills), lines.join('\n')).toBe(0)
    const align = launched.find(item => skillOf(item.promptText) === 'pair-capability-align-pr')!
    const reviews = launched.filter(item => skillOf(item.promptText) === 'pair-process-review')
    expect(reviews.map(item => item.promptText)).toEqual([
      expect.stringContaining(HEAD),
      expect.stringContaining(nextHead),
    ])
    expect(
      calls.filter(call => call.action === 'ci').map(call => call.data['expectedHead']),
    ).toEqual([HEAD, nextHead])
    expect(await run(['delivery'], skills, { approve: '627' })).toBe(0)
    expect(calls.find(call => call.action === 'merge')?.data).toMatchObject({
      pr: 12,
      head: nextHead,
    })
    for (const fact of [ref, HEAD, baseRef, baseSha]) expect(align.promptText).toContain(fact)
  })

  it('keeps fix and alignment allowances across head changes and resume', async () => {
    const fixes = ['1', '2', 'd'].map(char => char.repeat(40))
    const aligned = 'e'.repeat(40)
    const final = 'f'.repeat(40)
    const { calls, skills, setHead } = setup({}, false, final)
    let current = HEAD
    let reviews = 0
    let alignments = 0
    let fixCount = 0
    const scripted = {
      ...skills,
      'pair-process-review': () => {
        reviews++
        if (reviews <= 3)
          return fenced({
            status: 'failed',
            summary: 'Fix needed',
            reason: 'blocking-findings',
            verdict: 'changes-requested',
            reportPath: '.pair/working/reviews/report.md',
            reviewedHead: current,
            findings: [
              { id: 'F1', severity: 'Major', title: 'Regression', blocking: true, origin: 'new' },
            ],
          })
        return REVIEWED.replaceAll(HEAD, current)
      },
      'pair-process-fix': () => {
        current = fixes[fixCount++]!
        setHead(current)
        return fenced({ status: 'ok', summary: 'Fixed', head: current, resolutions: [] })
      },
      'pair-capability-align-pr': () => {
        const oldHead = current
        current = ++alignments === 1 ? aligned : final
        setHead(current)
        return fenced({
          status: 'ok',
          summary: 'Published',
          result: 'updated',
          handoff: JSON.stringify({ status: 'updated', oldHead, newHead: current, baseSha }),
        })
      },
    }
    expect(await run(['delivery'], scripted), lines.join('\n')).toBe(0)
    expect(alignments).toBe(2)
    expect(launched.filter(item => skillOf(item.promptText) === 'pair-process-fix')).toHaveLength(3)
    expect(
      launched
        .filter(item => skillOf(item.promptText) === 'pair-process-review')
        .map(item => item.promptText),
    ).toEqual([HEAD, ...fixes, aligned, final].map(head => expect.stringContaining(head)))
    expect(
      calls.filter(call => call.action === 'ci').map(call => call.data['expectedHead']),
    ).toEqual([fixes[2], aligned, final])
    expect(await run(['delivery'], scripted, { approve: '627' })).toBe(0)
    expect(calls.find(call => call.action === 'merge')?.data).toMatchObject({ pr: 12, head: final })
    expect(alignments).toBe(2)
  })

  it.each([
    ['malformed', { status: 'ok', summary: 'bad', result: 'updated', handoff: '{' }],
    [
      'contradictory status',
      {
        status: 'ok',
        summary: 'bad',
        result: 'updated',
        handoff: JSON.stringify({ status: 'unchanged', oldHead: HEAD, newHead: nextHead, baseSha }),
      },
    ],
    [
      'missing base SHA',
      {
        status: 'ok',
        summary: 'bad',
        result: 'updated',
        handoff: JSON.stringify({ status: 'updated', oldHead: HEAD, newHead: nextHead }),
      },
    ],
    [
      'wrong unchanged head',
      {
        status: 'ok',
        summary: 'bad',
        result: 'unchanged',
        handoff: JSON.stringify({ status: 'unchanged', head: nextHead }),
      },
    ],
  ])('stops before approval for %s alignment', async (_name, envelope) => {
    const { skills, calls } = setup(envelope)
    await run(['delivery'], skills)
    expect(
      JSON.parse(fs.readFileSync(join(runDir('delivery-627'), 'steps/align/result.json'))).reason,
    ).toBe('invalid-result')
    expect(calls.map(call => call.action)).not.toContain('approval-target')
    expect(calls.map(call => call.action)).not.toContain('merge')
  })
})

describe('#740 supervisor watch mode', () => {
  const setup = (on = 'blocked') => {
    write(
      '.pair/adoption/tech/workflows/quick.yaml',
      `version: 1\nname: quick\nsupervisor: { uses: supervisor, mode: watch, on: [${on}] }\nsteps:\n  implement: { kind: implement, escalate: { blocked: stop } }\n`,
    )
    write(
      '.pair/adoption/tech/workflows/supervisor.yaml',
      'version: 1\nname: supervisor\nsteps:\n  watch: { kind: generic, skill: my-skill, prompt: watch }\n',
    )
  }
  const blocked = fenced({ status: 'blocked', summary: 'dirty worktree', reason: 'dirty' })
  const ok = { outcome: 'success', detail: 'terminal event: success' } as const
  const result = (input: SpawnIterationInput, text: string) =>
    input.onEvent?.({ type: 'result', subtype: 'success', result: text })

  /** An MCP client over the real bridge, as the engine would run it. */
  async function connect(input: SpawnIterationInput) {
    const args = buildEngineArgs(input)
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!)
    const { command, args: bridgeArgs } = config.mcpServers['pair-supervisor']
    const child = spawn(command, bridgeArgs, { stdio: ['pipe', 'pipe', 'pipe'] })
    const lines = createInterface({ input: child.stdout })
    const replies = lines[Symbol.asyncIterator]()
    let id = 0
    const request = async (method: string, params: unknown) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`)
      return JSON.parse((await replies.next()).value as string)
    }
    await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    )
    return {
      tools: async () =>
        (await request('tools/list', {})).result.tools.map((tool: { name: string }) => tool.name),
      call: async (name: string, toolArgs: Record<string, unknown> = {}) =>
        (await request('tools/call', { name, arguments: toolArgs })).result.content[0]
          .text as string,
      close: () => {
        child.stdin.end()
        lines.close()
        child.kill()
      },
    }
  }

  /** The supervisor: reads events until the run ends, answers `react`, writes a final note. */
  const supervisor =
    (
      seen: string[],
      react: (
        event: { event: string },
        call: (name: string, args?: Record<string, unknown>) => Promise<string>,
      ) => Promise<void>,
    ) =>
    async (input: SpawnIterationInput) => {
      const mcp = await connect(input)
      try {
        for (;;) {
          const text = await mcp.call('next-event')
          if (text === 'run-ended') break
          const event = JSON.parse(text) as { event: string }
          seen.push(event.event)
          await react(event, mcp.call)
        }
        await mcp.call('note', { text: 'final note' })
      } finally {
        mcp.close()
      }
      result(input, fenced({ status: 'ok', summary: 'watched' }))
      return ok
    }

  it('launches the watcher once, delivers a listed block, applies its directive and ends it on run-end (AC-1, AC-5, AC-6, AC-7)', async () => {
    setup()
    const seen: string[] = []
    const prompts: string[] = []
    let steps = 0
    const watch = supervisor(seen, async (event, call) => {
      if (event.event === 'blocked')
        await call('retry', { note: 'fixed', prompt: 'use repaired files' })
    })
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          if (input.promptText.includes('my-skill')) {
            prompts.push(input.promptText)
            return watch(input)
          }
          result(input, ++steps === 1 ? blocked : IMPLEMENTED)
          return ok
        },
      },
    )
    expect(prompts).toHaveLength(1)
    expect(states()['implement']).toBe('ok')
    expect(seen).toEqual(
      expect.arrayContaining(['step-start', 'blocked', 'applied', 'step-end', 'run-end']),
    )
    expect(fs.readFileSync(join(runDir(), 'supervisor.md'))).toContain('final note')
    expect(lines.filter(line => line.includes('Supervisor:'))).toHaveLength(3)
  })

  it('exposes next-event and note only in watch mode (AC-2, AC-6)', async () => {
    setup()
    let tools: string[] = []
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          if (input.promptText.includes('my-skill')) {
            const mcp = await connect(input)
            tools = await mcp.tools()
            mcp.close()
            result(input, fenced({ status: 'ok', summary: 'watched' }))
            return ok
          }
          result(input, IMPLEMENTED)
          return ok
        },
      },
    )
    expect(tools).toEqual(expect.arrayContaining(['next-event', 'note', 'retry', 'kill']))
  })

  it('reports a stall to the watcher and kills the step only on its kill directive (AC-3, AC-4)', async () => {
    setup('failed')
    const seen: string[] = []
    const watch = supervisor(seen, async (event, call) => {
      if (event.event === 'stall') await call('kill', { note: 'stuck for good' })
    })
    await run(
      ['quick'],
      {},
      {},
      {
        runIteration: async input => {
          if (input.promptText.includes('my-skill')) return watch(input)
          await new Promise<void>(resolve => {
            input.watch?.bind({ kill: resolve, acknowledge: () => undefined })
            input.watch?.onStall()
          })
          return { outcome: 'failed', detail: 'stopped by the supervisor' }
        },
      },
    )
    expect(seen).toEqual(expect.arrayContaining(['stall', 'applied']))
    expect(states()['implement']).toBe('failed')
  })

  it('counts the whole watch session once in the telemetry (AC-9)', async () => {
    setup()
    await run(
      ['quick'],
      {},
      { telemetry: true },
      {
        runIteration: async input => {
          if (input.promptText.includes('my-skill'))
            return supervisor([], async () => undefined)(input)
          result(input, IMPLEMENTED)
          return ok
        },
      },
    )
    const rows = fs
      .readFileSync(join(runDir(), 'telemetry.jsonl'))
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as { type: string })
    expect(rows.filter(row => row.type === 'supervisor')).toHaveLength(1)
  })
})
