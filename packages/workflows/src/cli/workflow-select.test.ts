import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { start } from '../engine'
import { sessionRun } from './session'
import { selectCards } from './workflow-select'

const board = vi.hoisted(() => ({
  cards: [] as Record<string, unknown>[],
  deps: {} as Record<string, string[]>,
}))
const mk = (id: string, status: string, extra = {}) => ({
  id,
  title: `t${id}`,
  body: '',
  labels: [],
  closed: false,
  boardState: status,
  status,
  ...extra,
})

vi.mock('../worktree/session', () => ({
  sessionCardStatus: (_a: string, _m: string, view: { status: string }) => view.status,
}))
vi.mock('./workflow-facts', () => ({
  runWorkflowOperation: (_p: unknown, _s: unknown, _c: string, { action }: { action: string }) =>
    action === 'workflow-cards'
      ? { cards: board.cards }
      : board.cards.map(c => ({ id: c.id, prerequisites: board.deps[c.id as string] ?? [] })),
}))
vi.mock('./session-project', () => ({
  workflowScripts: () => '',
  controlStateScript: () => '',
  workflowConfiguration: () => undefined,
  workflowDefinition: () => ({
    workflow: { name: 'delivery', select: { filter: { status: ['Ready'] } } },
  }),
}))

const source = {
  file: 'delivery.yaml',
  text: 'version: 1\nname: delivery\nsteps:\n  work: { kind: generic, skill: x }\n',
}
let main = ''
beforeEach(() => {
  main = mkdtempSync(join(process.cwd(), 'select-test-'))
})
afterEach(() => rmSync(main, { recursive: true, force: true }))
const input = { workflow: 'delivery', root: '1', engine: 'claude' }

it('#849 AC2/AC4 filters by status, orders by id and annotates blockers', async () => {
  board.cards = [
    mk('12', 'Ready'),
    mk('3', 'Ready'),
    mk('5', 'Draft'),
    mk('9', 'Ready', { closed: true }),
  ]
  board.deps = { '12': ['3', '77'] }
  const out = await selectCards({ main, cwd: main, scriptDir: main }, input)
  expect(out.cards.map(c => [c.id, c.runId, c.blockedBy, c.outside])).toEqual([
    ['3', 'delivery-3', [], []],
    ['12', 'delivery-12', ['3'], ['77']],
  ])
  expect(out.excluded).toEqual([
    { id: '5', reason: 'selection filter' },
    { id: '9', reason: 'card closed' },
  ])
})

it('#849 AC6 resumes an unfinished run first whatever its status; --no-resume skips it', async () => {
  board.cards = [mk('2', 'Ready'), mk('7', 'Review')]
  board.deps = {}
  await start(sessionRun(main, 'delivery-7'), source, { card: '7' })
  const project = { main, cwd: main, scriptDir: main }
  const out = await selectCards(project, input)
  expect(out.cards.map(c => [c.id, c.resume])).toEqual([
    ['7', true],
    ['2', false],
  ])
  const fresh = await selectCards(project, { ...input, noResume: true })
  expect(fresh.cards.map(c => c.id)).toEqual(['2'])
  expect(fresh.excluded).toEqual([{ id: '7', reason: 'unfinished run (--no-resume)' }])
})

it('#849 reports none selected', async () => {
  board.cards = []
  const out = await selectCards({ main, cwd: main, scriptDir: main }, input)
  expect(out).toMatchObject({ cards: [], message: 'none selected' })
})
