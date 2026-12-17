import { InMemoryFileSystemService } from '@pair/content-ops/test-utils/in-memory-fs'
import { join } from 'path'
import { afterEach, beforeEach, vi } from 'vitest'
import classifyRiskDefinition from '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/workflows/classify-risk.yaml?raw'
import quickDefinition from '../../../../../packages/knowledge-hub/dataset/.pair/adoption/tech/workflows/quick.yaml?raw'
import portableQuick from '../../../../../packages/knowledge-hub/dataset/.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml?raw'
import baseConfig from '../../../config.json'
import { handleRunCommand } from './handler'
import { runHostProcess } from './host-process'
import { parseRunCommand } from './parser'
import { acquireRunLock } from './run-lock'
import { type SpawnIterationInput } from './spawn'
import type { WorkflowHostDependencies } from './workflow-host'

/** Shared harness for the workflow host suites: US-652 `pair run <workflow> --card <id>` through the command entry point, with a fake launcher, fake skills and in-memory project files. */

export const hostProcess = vi.mocked(runHostProcess)
export const success = (stdout = '') => ({ status: 0, stdout, stderr: '' })

export const HEAD = 'a'.repeat(40)
export const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
export const IMPLEMENTED = fenced({
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
})
export const REVIEWED = fenced({
  status: 'ok',
  summary: 'approved',
  verdict: 'approved',
  reviewedHead: HEAD,
  reportPath: '.pair/working/reviews/12/report.md',
  findings: [],
})
export const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    gates: [quality-gate]
  review:
    kind: review
`
export const REGISTRY = `### Custom Gate Registry

| Order | Key | Gate | Command |
| --- | --- | --- | --- |
| 1 | quality-gate | Quality Gate | \`true\` |
`

/** A fake skill answers with the agent's final message, `undefined` when the agent dies, or throws on a crash. */
export type FakeSkill = (input: SpawnIterationInput) => string | undefined
export type Launched = Pick<SpawnIterationInput, 'promptText' | 'cwd' | 'autonomyArgs'>

export const project = '/project'
export let fs: InMemoryFileSystemService
export const release = vi.fn()
export const lines: string[] = []
export const launched: Launched[] = []

export const write = (path: string, content: string) => {
  fs.mkdirSync(join(project, path, '..'), { recursive: true })
  fs.writeFileSync(join(project, path), content)
}
export const runDir = (id = 'quick-627') => join(project, '.pair/working/runs', id)
export const runLedger = (id = 'quick-627') => {
  const { instanceId } = JSON.parse(fs.readFileSync(join(runDir(id), 'state.json'))) as {
    instanceId: string
  }
  return join(project, '.pair/working/telemetry', `${id}--${instanceId}.jsonl`)
}
export const states = (id?: string) =>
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
export const skillOf = (prompt: string) => /^(?:\/|Run the )(\S+)/.exec(prompt)?.[1] ?? ''

export function deps(
  skills: Record<string, FakeSkill>,
  over: Partial<WorkflowHostDependencies> = {},
) {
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

export const OK = {
  'pair-process-implement': () => IMPLEMENTED,
  'pair-process-review': () => REVIEWED,
  'pair-capability-classify': () =>
    fenced({
      status: 'ok',
      summary: 'Classified',
      tier: 'risk:green',
      assessed: 'risk:green',
      kept: false,
    }),
}

export const run = (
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

export function installHostHarness() {
  beforeEach(() => {
    fs = new InMemoryFileSystemService(
      {
        '/project/config.json': JSON.stringify(baseConfig),
        '/kb/dataset/.pair/adoption/tech/workflows/quick.yaml': quickDefinition as string,
        '/kb/dataset/.pair/adoption/tech/workflows/classify-risk.yaml':
          classifyRiskDefinition as string,
        '/kb/dataset/.pair/knowledge/guidelines/collaboration/automation/workflow-examples/quick.yaml':
          portableQuick as string,
      },
      project,
      project,
    )
    release.mockReset()
    vi.mocked(acquireRunLock).mockReset().mockReturnValue({ kind: 'acquired', release })
    lines.length = 0
    launched.length = 0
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
}
