import { join } from 'node:path'
import type { Configuration } from '../configuration'
import {
  completedRun,
  effectiveConfiguration,
  identityOf,
  openFanoutRun,
  type RunDirectory,
  type StepLaunch,
} from '../engine'
import { CARD_STATES, cardStateOf, cardStateToConfirm, type CardState, type Step } from '../grammar'
import type { WorkflowHost } from '../host'
import type { StepResult } from '../kinds'
import { runHostProcess } from '../worktree/host-process'
import { sessionCardStatus } from '../worktree/session'
import { riskTagFamily } from './risk-tag-family'
import { readOptional } from './session-files'
import { hostSteps } from './host-steps'
import {
  controlStateScript,
  workflowScripts,
  isSafeText,
  readAdoption,
  type Project,
} from './session-project'
import {
  assignCard,
  cardEligibility,
  configuredHostTimeout,
  readWorkflowCard,
  runWorkflowOperation,
  type HostOperation,
  type WorkflowCard,
} from './workflow-facts'

type HostInput = Pick<Parameters<typeof hostSteps>[0], 'reply' | 'onPark'> & {
  worktree: string | undefined
  steps: readonly Step[]
  host?: 'claude-workflow' | undefined
}

function boardTransition(
  steps: readonly Step[],
  setState: (state: CardState) => Promise<unknown>,
  warn: (message: string) => void,
): NonNullable<WorkflowHost['transition']> {
  return async event => {
    const step = steps.find(candidate => candidate.id === event.step)
    if (step === undefined || cardStateToConfirm(step)) return
    const set = cardStateOf(step)
    const when = event.state === 'running' ? 'start' : event.state === 'ok' ? 'end' : undefined
    if (set === undefined || set.when !== when) return
    try {
      await setState(set.state)
    } catch (error) {
      warn(`Warning: card state ${set.state} not set: ${(error as Error).message}`)
    }
  }
}

/** The card's assignment and the check of its eligibility. */
const cardClaim = (operation: HostOperation, card: string, worktree: string) => ({
  assignCard: (assign: Parameters<typeof assignCard>[2]) =>
    assignCard(operation, card, assign, warn),
  ...cardEligibility(operation, worktree),
})

function cardFacts(
  { labels, boardState, boardError, assignees }: WorkflowCard,
  family: string | null | undefined,
) {
  return {
    labels,
    ...(family !== undefined && { riskTagFamily: family }),
    ...(boardState !== null && { status: boardState }),
    ...(boardError !== undefined && { statusError: boardError }),
    ...(assignees !== undefined && { assignees }),
  }
}

async function brainstormFacts(step: StepLaunch, result: StepResult, operation: HostOperation) {
  const root = step.inputs['card']
  if (typeof root !== 'string') throw new Error('brainstorm root is missing')
  return (await operation({
    action: 'brainstorm-cards',
    card: root,
    data: { cards: result['cards'] },
  })) as { root: string; cards: { id: string; ancestors: string[] }[] }
}

function resultFacts(
  main: string,
  cardView: () => Promise<WorkflowCard>,
  operation: HostOperation,
) {
  let mapping: Partial<Record<CardState, string>> = {}
  return {
    async readResultFacts(step: StepLaunch, result: StepResult) {
      if (step.kind === 'brainstorm') return brainstormFacts(step, result, operation)
      if (step.kind === 'implement')
        return (await operation({
          action: 'workflow-pr-head',
          card: String(Number(result['pr'])),
        })) as { head: string }
      const view = await cardView()
      if (view.boardError !== undefined) throw new Error(view.boardError)
      if (step.pendingSuccess !== undefined)
        mapping = (await operation({
          action: 'board-mapping',
          card: '',
          data: undefined,
        })) as typeof mapping
      const family = riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
      return {
        card: { ...view, boardStatus: view.boardState },
        ...(family !== undefined && { riskTagFamily: family }),
      }
    },
    isAtLeastBoardStatus(status: string | null, target: CardState) {
      return (
        CARD_STATES.findIndex(state => mapping[state] === status) >= CARD_STATES.indexOf(target)
      )
    },
  }
}

async function prRiskFloor(operation: HostOperation, main: string, pr: number) {
  const family = riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
  if (family === null) return undefined
  const view = (await operation({ action: 'pr-labels', card: String(pr) })) as
    | { labels: readonly string[] }
    | { error: string }
  if ('error' in view) throw new Error(view.error)
  const { labels } = view
  return ['red', 'yellow', 'green'].find(tier => labels.includes(`${family ?? 'risk'}:${tier}`))
}

async function sessionLaunch(): Promise<never> {
  throw new Error('The session must dispatch agent steps from next')
}

const warn = (message: string) => process.stderr.write(`${message}\n`)
const mappingOperation =
  (operation: HostOperation, card: string, adoption: string): HostOperation =>
  request =>
    operation(
      request.action === 'board-mapping'
        ? { action: 'board-mapping', card, data: adoption }
        : request,
    )

async function sessionFanoutCards(
  project: Project,
  run: RunDirectory,
  step: StepLaunch,
  operation: HostOperation,
): Promise<string[]> {
  const { main } = project
  const workflow = identityOf(run).workflow
  const cards: string[] = []
  for (const card of new Set(step.each?.cards ?? [])) {
    const dir = join(main, '.pair/working/runs', `${workflow}-${card}`)
    if (completedRun({ files: run.files, dir }, { card, workflow })) continue
    const view = await readWorkflowCard(operation, card)
    if (view.boardError) throw new Error(view.boardError)
    if (view.closed || !view.labels.some(label => label.toLowerCase() === 'user story')) continue
    const status = sessionCardStatus(controlStateScript(project), main, view)
    if (status === null) throw new Error(`card-status-unavailable: ${card}`)
    if (status === 'Draft') cards.push(card)
  }
  return cards
}

function sessionFanout(
  project: Project,
  run: RunDirectory,
  operation: HostOperation,
): NonNullable<WorkflowHost['fanout']> {
  return async step => {
    const { main } = project
    const workflow = identityOf(run).workflow
    let cards: string[]
    try {
      cards = await sessionFanoutCards(project, run, step, operation)
    } catch (error) {
      return { status: 'failed', reason: 'fanout-selection-unavailable', summary: String(error) }
    }
    if (!cards.length) return { status: 'ok', summary: 'Cards completed' }
    const children = await Promise.all(cards.map(card => openFanoutRun(run, step, card)))
    const result = await runHostProcess(
      'pair-cli',
      ['run', workflow, '--card', cards.join(','), '--filter', 'user story', '--status', 'Draft'],
      main,
      { timeout: 0 },
    )
    if (result.error || result.status !== 0)
      return {
        status: 'failed',
        reason: 'fanout-failed',
        summary: result.error?.message ?? result.stderr ?? 'Card batch failed',
      }
    const parked = children.some(
      (child, index) => !completedRun(child, { card: cards[index]!, workflow }),
    )
    return parked
      ? { status: 'needs-decision', reason: 'fanout-parked', summary: 'Some cards are waiting' }
      : { status: 'ok', summary: 'Cards completed' }
  }
}

export function sessionHostOperation(
  main: string,
  locate: () => string,
  configuration?: Configuration,
): HostOperation {
  const hostCommandTimeoutMs = configuredHostTimeout(configuration)
  return request =>
    runWorkflowOperation(runHostProcess, locate, main, { ...request, hostCommandTimeoutMs })
}

export function sessionHost(
  project: Project,
  run: RunDirectory,
  { worktree, steps, reply, onPark, host }: HostInput,
): WorkflowHost {
  if (worktree === undefined) throw new Error('invalid-lease: missing worktree')
  const scripts = workflowScripts(project)
  const { main } = project
  const { card } = identityOf(run)
  const adoption = readAdoption(project)
  const operation = sessionHostOperation(main, () => scripts, effectiveConfiguration(run))
  const call = (action: string, data: unknown) => operation({ action, card, data })
  const cardView = (owners?: boolean) => readWorkflowCard(operation, card, owners)
  const family = () => riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
  const setsState = (state: CardState) => call('board-state', { state, adoption })
  return {
    id: host ?? 'session',
    files: run.files,
    style: 'instruction',
    isSafeText,
    fanout: sessionFanout(project, run, operation),
    launch: sessionLaunch,
    readPrRiskFloor: pr => prRiskFloor(operation, main, pr),
    riskTagFamily: family,
    card: async filter => cardFacts(await cardView(filter.assignee !== undefined), family()),
    ...cardClaim(operation, card, worktree),
    async commentOnCard({ marker, body }) {
      await call('comment-on-card', { marker, body })
    },
    warn,
    ...hostSteps({
      run,
      main,
      worktree,
      adoption,
      operation,
      process: runHostProcess,
      channel: 'session',
      reply,
      onPark,
    }),
    ...resultFacts(main, cardView, mappingOperation(operation, card, adoption)),
    async confirmState(target) {
      await setsState(target)
    },
    transition: boardTransition(steps, setsState, warn),
  }
}
