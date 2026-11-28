import { join } from 'node:path'
import { identityOf, type RunDirectory, type StepLaunch } from '../engine'
import { CARD_STATES, cardStateOf, cardStateToConfirm, type CardState, type Step } from '../grammar'
import type { WorkflowHost } from '../host'
import type { StepResult } from '../kinds'
import { runHostProcess } from '../worktree/host-process'
import { sessionCard, sessionPrHead, sessionPrLabels } from '../worktree/session'
import { riskTagFamily } from './risk-tag-family'
import { readOptional } from './session-files'
import { hostSteps } from './host-steps'
import { cycleScripts, isSafeText, readAdoption, type Project } from './session-project'
import { assignCard, runWorkflowOperation, type HostOperation } from './workflow-facts'

type HostInput = Pick<Parameters<typeof hostSteps>[0], 'reply' | 'onPark'> & {
  worktree: string | undefined
  steps: readonly Step[]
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

function cardFacts(
  { labels, boardState, boardError, assignees }: ReturnType<typeof sessionCard>,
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

function resultFacts(
  scripts: string,
  main: string,
  cardView: () => ReturnType<typeof sessionCard>,
  operation: HostOperation,
) {
  let mapping: Partial<Record<CardState, string>> = {}
  return {
    async readResultFacts(step: StepLaunch, result: StepResult) {
      if (step.kind === 'brainstorm') {
        const root = step.inputs['card']
        if (typeof root !== 'string') throw new Error('brainstorm root is missing')
        return (await operation({
          action: 'brainstorm-cards',
          card: root,
          data: { cards: result['cards'] },
        })) as { root: string; cards: { id: string; ancestors: string[] }[] }
      }
      if (step.kind === 'implement')
        return { head: sessionPrHead(scripts, main, Number(result['pr'])) }
      if (step.kind === 'classify' && step.inputs['pr'] !== undefined) {
        const family = riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
        return {
          pr: { labels: sessionPrLabels(scripts, main, Number(step.inputs['pr'])) },
          ...(family !== undefined && { riskTagFamily: family }),
        }
      }
      const view = cardView()
      if (step.kind !== 'classify' && view.boardError !== undefined)
        throw new Error(view.boardError)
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

async function prRiskFloor(scripts: string, main: string, pr: number) {
  const family = riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
  if (family === null) return undefined
  const labels = sessionPrLabels(scripts, main, pr)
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

export function sessionHost(
  project: Project,
  run: RunDirectory,
  { worktree, steps, reply, onPark }: HostInput,
): WorkflowHost {
  if (worktree === undefined) throw new Error('invalid-lease: missing worktree')
  const scripts = cycleScripts(project)
  const { main } = project
  const { card } = identityOf(run)
  const adoption = readAdoption(project)
  const operation: HostOperation = request =>
    runWorkflowOperation(runHostProcess, () => scripts, main, request)
  const call = (action: string, data: unknown) => operation({ action, card, data })
  const cardView = () => sessionCard(scripts, main, card)
  const family = () => riskTagFamily(readOptional(join(main, '.pair/adoption/tech/risk-matrix.md')))
  const setsState = (state: CardState) => call('board-state', { state, adoption })
  return {
    id: 'session',
    files: run.files,
    style: 'instruction',
    isSafeText,
    launch: sessionLaunch,
    readPrRiskFloor: pr => prRiskFloor(scripts, main, pr),
    riskTagFamily: family,
    card: async filter =>
      cardFacts(sessionCard(scripts, main, card, filter.assignee !== undefined), family()),
    assignCard: assign => assignCard(operation, card, assign, warn),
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
    ...resultFacts(scripts, main, cardView, mappingOperation(operation, card, adoption)),
    async confirmState(target) {
      await setsState(target)
    },
    transition: boardTransition(steps, setsState, warn),
  }
}
