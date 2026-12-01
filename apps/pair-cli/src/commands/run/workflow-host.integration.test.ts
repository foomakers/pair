import { fileSystemService as disk } from '@pair/content-ops'
import { hashOf, start, type RunStateFile } from '@pair/workflows'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import openCodeIntermediate from './__fixtures__/opencode-intermediate-steps.jsonl?raw'
import openCodeSuccess from './__fixtures__/opencode-success.jsonl?raw'
import piSuccess from './__fixtures__/pi-success.jsonl?raw'
import { acquireRunLock } from './run-lock'
import { buildEngineArgs, spawnIteration, type SpawnIterationInput } from './spawn'
import type { WorkflowHostDependencies } from './workflow-host'

import {
  fenced,
  fs,
  HEAD,
  hostProcess,
  IMPLEMENTED,
  installHostHarness,
  launched,
  lines,
  OK,
  project,
  QUICK,
  REGISTRY,
  release,
  REVIEWED,
  run,
  runDir,
  skillOf,
  states,
  success,
  write,
} from './workflow-host.harness'

vi.mock('#config/kb-resolver', () => ({
  getKnowledgeHubDatasetPath: () => '/kb/dataset',
}))
vi.mock('./run-lock', () => ({ acquireRunLock: vi.fn() }))
vi.mock('./host-process', () => ({ runHostProcess: vi.fn() }))
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))

installHostHarness()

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
