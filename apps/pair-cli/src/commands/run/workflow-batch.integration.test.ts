import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowHostDependencies } from './workflow-host'
import {
  fenced,
  fs,
  hostProcess,
  installHostHarness,
  lines,
  project,
  run,
  runDir,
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

const WORKFLOW = `version: 1
name: quick
steps:
  prepare: { kind: generic, skill: my-skill }
  check: { kind: generic, skill: my-skill }
`

type StageEvent = { event: string; card?: string; stage?: string; eligibility?: object }

/** Replays the cards against a fake tracker that closes one of them while its first step runs. */
async function replay(ids: string[], closing: string, options: Record<string, unknown> = {}) {
  const closed = new Set<string>()
  const actions: string[] = []
  write('.pair/adoption/tech/workflows/quick.yaml', WORKFLOW)
  write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
  hostProcess.mockImplementation(async (_bin, args) => {
    const [, action, , raw] = args
    actions.push(String(action))
    const id = (JSON.parse(raw ?? '{}') as { cards?: string }).cards ?? ''
    return success(
      JSON.stringify({ cards: [{ id, closed: closed.has(id), assignees: ['alice'] }] }),
    )
  })
  const readSelection: NonNullable<WorkflowHostDependencies['readSelection']> = async () => ({
    cards: ids.map(id => ({
      id,
      title: `Card ${id}`,
      labels: [],
      status: 'Ready',
      boardState: 'Ready',
      closed: false,
      prerequisites: [],
      body: '',
    })),
  })
  const mySkill = ({ promptText }: { promptText: string }) => {
    if (promptText.includes(`- card: ${closing}`)) closed.add(closing)
    return fenced({ status: 'ok', summary: 'Passed' })
  }
  const exit = await run(
    ['quick'],
    { 'my-skill': mySkill },
    { card: ids.join(','), json: true, ...options },
    { readSelection },
  )
  expect(exit, lines.join('\n')).toBe(0)
  const events = vi
    .mocked(process.stdout.write)
    .mock.calls.map(([chunk]) => String(chunk))
    .join('')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as StageEvent)
  const stage = (card: string, name: string) =>
    events.find(event => event.card === card && event.stage === name)?.eligibility
  const outcomes = (card: string) =>
    (
      JSON.parse(fs.readFileSync(`${runDir(`quick-${card}`)}/state.json`)) as {
        eligibility: { boundaries: { step: string; outcome: string }[] }
      }
    ).eligibility.boundaries.map(({ step, outcome }) => `${step}:${outcome}`)
  return { stage, outcomes, actions }
}

// Outcomes and the worktree path travel through run paths: same replay on each CI platform.
describe.each(['darwin', 'linux'] as const)('platform %s: #917 two-card replay', platform => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { ...original, value: platform })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', original)
  })

  it.each([
    ['in sequence', {}],
    ['in parallel', { parallel: '2' }],
  ])('AC5, AC6: replays two cards %s, one closed between two steps', async (_name, options) => {
    const { stage, outcomes, actions } = await replay(['627', '628'], '627', options)

    expect(stage('627', 'prepare')).toEqual({ outcome: 'eligible', at: expect.any(String) })
    expect(stage('627', 'check')).toEqual({
      outcome: 'ineligible',
      at: expect.any(String),
      fact: 'closed',
      suggested: 'parked',
      worktree: `${project}/worktrees/627`,
      continues: ['628'],
    })
    expect(outcomes('627')).toEqual(['prepare:eligible', 'check:ineligible'])

    expect(stage('628', 'check')).toEqual({ outcome: 'eligible', at: expect.any(String) })
    expect(outcomes('628')).toEqual(['prepare:eligible', 'check:eligible'])
    for (const card of ['627', '628'])
      expect(states(`quick-${card}`)).toEqual({ prepare: 'ok', check: 'ok' })
    expect(new Set(actions)).toEqual(new Set(['workflow-cards']))
  })
})

describe('#917 runs named next to an ineligible card', () => {
  it.each([
    ['the other card already finished', ['627', '628'], '628'],
    ['the card runs alone', ['627'], '627'],
  ])('AC5: names no other run when %s', async (_name, ids, closing) => {
    const { stage } = await replay(ids, closing)
    expect(stage(closing, 'check')).toMatchObject({ outcome: 'ineligible' })
    expect(stage(closing, 'check')).not.toHaveProperty('continues')
  })
})

describe('#923 AC2, AC6: host command timeout of the merged-card read (F4, F6)', () => {
  const CONFIGURATION = 'version: 1\ndefaults: { engine: claude }\n'

  it.each([
    { source: 'configuration', seconds: 90, readMs: 45_000, outcome: '#627 done' },
    { source: 'configuration', seconds: 5, readMs: 10_000, outcome: '#627 parked' },
    { source: 'tier', seconds: 90, readMs: 45_000, outcome: '#627 done' },
    { source: 'default', seconds: 30, readMs: 45_000, outcome: '#627 parked' },
  ])(
    'a $seconds s limit from the $source against a $readMs ms read gives $outcome',
    async ({ source, seconds, readMs, outcome }) => {
      const limit = source === 'default' ? '' : `host-command-timeout-seconds: ${seconds}\n`
      write(
        '.pair/adoption/tech/workflows/quick.yaml',
        `${WORKFLOW}select: { filter: { status: [Ready] } }\n`,
      )
      write('.claude/skills/pair-capability-workflow/scripts/workflow-facts.mjs', '')
      write(
        '.pair/adoption/tech/configurations/base.yaml',
        `${CONFIGURATION}name: base\n${source === 'tier' ? '' : limit}`,
      )
      write('.pair/adoption/tech/configurations/slow.yaml', `${CONFIGURATION}name: slow\n${limit}`)
      write(
        'pair.config.json',
        JSON.stringify({
          workflows: {
            quick: {
              configuration: 'base',
              ...(source === 'tier' && { tiers: { 'risk:red': 'slow' } }),
            },
          },
        }),
      )
      let closed = false
      hostProcess.mockImplementation(async (_bin, args, _cwd, options) => {
        const [, action, , raw] = args
        if (action === 'linked-pr-merged')
          return (options?.timeout ?? 0) < readMs
            ? { ...success(), status: null, timedOut: true, error: new Error('ETIMEDOUT') }
            : success('true')
        const ids = (JSON.parse(raw ?? '{}') as { cards?: string }).cards?.split(',') ?? []
        if (action === 'workflow-dependencies')
          return success(JSON.stringify(ids.map(id => ({ id, prerequisites: [] }))))
        return success(
          JSON.stringify({
            cards: ids.map(id => ({
              id,
              title: `Card ${id}`,
              body: '',
              labels: ['risk:red'],
              boardState: 'Ready',
              closed: closed && id === '627',
              assignees: [],
            })),
          }),
        )
      })
      const skills = {
        'my-skill': () => fenced({ status: 'needs-decision', summary: 'Asks', reason: 'choice' }),
      }
      await run(['quick'], skills, { card: '627,628' })
      expect(states('quick-627')['prepare'], lines.join('\n')).not.toBe('pending')

      closed = true
      lines.length = 0
      vi.mocked(process.stdout.write).mockClear()
      await run(['quick'], skills, { card: '627,628' })

      const output = vi.mocked(process.stdout.write).mock.calls.map(([chunk]) => String(chunk))
      expect(output.join('')).toContain(outcome)
      const shown = [...lines, ...output].join('\n')
      const timeout = new RegExp(`#627.*${seconds * 1000} ms.*host-command-timeout-seconds`)
      if (seconds * 1000 < readMs) expect(shown).toMatch(timeout)
      else expect(shown).not.toMatch(timeout)
    },
  )
})
