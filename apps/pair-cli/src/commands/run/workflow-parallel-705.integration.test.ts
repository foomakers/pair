import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileSystemService as fs } from '@pair/content-ops'
import { handleRunCommand } from './handler'
import { parseRunCommand } from './parser'
import type { WorkflowHostDependencies } from './workflow-host'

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

  const code = await handleRunCommand(parseRunCommand({ card: '627', cwd: project }, ['fan']), fs, {
    workflow,
  })

  const state = JSON.parse(fs.readFileSync(join(project, '.pair/working/runs/fan-627/state.json')))
  expect(code).toBe(0)
  expect(peak).toBe(2)
  expect(state.steps['review-a'].state).toBe('ok')
  expect(state.steps['review-b'].state).toBe('ok')
})

// The test cwd is an in-memory path with no git repository: the lookup falls back to cwd.
vi.mock('./main-checkout', async importOriginal => ({
  ...(await importOriginal<typeof import('./main-checkout')>()),
  mainCheckoutOrCwd: (cwd: string) => cwd,
}))
