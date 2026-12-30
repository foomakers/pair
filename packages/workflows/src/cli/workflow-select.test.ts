import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { start } from '../engine'
import { sessionRun } from './session'
import { readSelectionCards, selectCards } from './workflow-select'

it('#940 / #920 preserves requested factory facts when reading card groups', async () => {
  const operate = vi.fn(async (_action: string, _card: string, data?: unknown) => {
    const request = data as { idsOnly?: boolean }
    return request.idsOnly ? { ids: ['1'] } : { cards: [{ id: '1' }] }
  })
  await readSelectionCards(operate, { factoryFacts: ['status'] })
  expect(operate).toHaveBeenLastCalledWith('workflow-cards', '', {
    cards: '1',
    listedIds: true,
    factoryFacts: ['status'],
  })
})

type Request = { action: string; data?: { root?: string; idsOnly?: boolean; cards?: string } }

const board = vi.hoisted(() => ({
  cards: [] as Record<string, unknown>[],
  deps: {} as Record<string, string[]>,
  read: vi.fn<(request: Request) => unknown>(),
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
  runWorkflowOperation: (_p: unknown, _s: unknown, _c: string, request: Request) =>
    board.read(request),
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
  board.read
    .mockReset()
    .mockImplementation(({ action }) =>
      action === 'workflow-cards'
        ? { cards: board.cards }
        : board.cards.map(c => ({ id: c.id, prerequisites: board.deps[c.id as string] ?? [] })),
    )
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

it('#940 AC3 reports zero cards read when listing times out', async () => {
  const timeout = new Error('host command timed out after 180000ms')
  board.read.mockRejectedValueOnce(timeout)

  await expect(selectCards({ main, cwd: main, scriptDir: main }, input)).rejects.toMatchObject({
    message: 'workflow-cards: 0 of unknown cards read: host command timed out after 180000ms',
    cause: timeout,
  })
})

it.each([0, 1, 35, 100])('#940 AC1/AC2 selects %i cards with bounded reads', async count => {
  const sorted = Array.from({ length: count }, (_, index) => String(index + 2))
  const listed = [...sorted].reverse()
  const unreadable = count === 35 ? '27' : undefined
  const selected = sorted.filter(id => id !== unreadable)
  const outside = count > 0 ? ['999'] : []
  board.read.mockImplementation(({ action, data }) => {
    if (action === 'workflow-cards' && data?.idsOnly) return { ids: listed }
    const ids = data?.cards?.split(',') ?? listed
    return action === 'workflow-cards'
      ? {
          cards: ids.map(id =>
            id === unreadable ? { id, error: 'card-unreadable: offline' } : mk(id, 'Ready'),
          ),
        }
      : ids.map(id => ({ id, prerequisites: id === sorted.at(-1) ? outside : [] }))
  })

  const out = await selectCards({ main, cwd: main, scriptDir: main }, input)
  expect(out.cards.map(card => card.id)).toEqual(selected)
  expect(out.cards.at(-1)?.outside ?? []).toEqual(outside)
  expect(out.excluded).toEqual(
    unreadable ? [{ id: unreadable, reason: 'card-unreadable: offline' }] : [],
  )

  const [listing, ...reads] = board.read.mock.calls.map(([request]) => request)
  expect(listing).toMatchObject({ action: 'workflow-cards', data: { root: '1', idsOnly: true } })
  const groups = (ids: string[]) =>
    ids
      .filter((_, index) => index % 10 === 0)
      .map((_, index) => ids.slice(index * 10, index * 10 + 10).join(','))
  expect(reads.map(({ action, data }) => [action, data?.cards])).toEqual([
    ...groups(listed).map(cards => ['workflow-cards', cards]),
    ...groups(selected).map(cards => ['workflow-dependencies', cards]),
  ])
})
