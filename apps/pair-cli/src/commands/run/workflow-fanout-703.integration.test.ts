import { afterEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileSystemService as fs } from '@pair/content-ops'
import { expandedWorkflowSource, next, record, start, validate } from '@pair/workflows'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import type { WorkflowHostDependencies } from './workflow-host'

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
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))
