import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { fileSystemService as fs } from '@pair/content-ops'
import { expandedWorkflowSource, next, record, start, validate } from '@pair/workflows'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import type { WorkflowHostDependencies } from './workflow-host'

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
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))
