import { join } from 'node:path'
import { completedRun, STATE_FILE } from '../engine'
import { hostTimeoutMessage } from '../host/host-timeout'
import { dependencyGraph } from '../schedule/dependencies'
import { blockedBy } from '../schedule/ready'
import { effectiveSelection, orderCards, type CardFacts } from '../select'
import { CARD_STATES, type CardState } from '../grammar'
import { runHostProcess } from '../worktree/host-process'
import { sessionCardStatus } from '../worktree/session'
import { sessionRun } from './session'
import {
  controlStateScript,
  workflowConfiguration,
  workflowDefinition,
  workflowScripts,
  type Project,
} from './session-project'
import { runWorkflowOperation, type Operation } from './workflow-facts'

const CARD_GROUP_SIZE = 10

type CardList<T> = { cards: T[]; assignee?: string }
type ListedCard = [id: string, card: unknown]
type CardIds = { ids: string[]; assignee?: string; listedCards?: ListedCard[] }
type CardScope = Partial<Record<'cards' | 'root' | 'filter' | 'assignee', string | undefined>> & {
  factoryFacts?: readonly string[] | undefined
}

export async function readCardGroups<T>(
  operate: Operation,
  action: 'workflow-cards' | 'workflow-dependencies',
  ids: readonly string[],
  details?: {
    listedIds: true
    factoryFacts?: readonly string[] | undefined
    listedCards?: ListedCard[] | undefined
  },
): Promise<T[]> {
  const { listedCards, ...options } = details ?? {}
  const inventory = new Map(listedCards)
  const rows: T[] = []
  for (let index = 0; index < ids.length; index += CARD_GROUP_SIZE) {
    const groupIds = ids.slice(index, index + CARD_GROUP_SIZE)
    const cached = groupIds.filter(id => inventory.has(id)).map(id => [id, inventory.get(id)])
    let group: unknown
    try {
      group = await operate(action, '', {
        cards: groupIds.join(','),
        ...options,
        ...(cached.length > 0 && { listedCards: cached }),
      })
    } catch (error) {
      const timeout = hostTimeoutMessage(error)
      if (timeout === undefined) throw error
      throw new Error(`${action}: ${rows.length} of ${ids.length} cards read: ${timeout}`, {
        cause: error,
      })
    }
    rows.push(...(action === 'workflow-cards' ? (group as CardList<T>).cards : (group as T[])))
  }
  return rows
}

export async function readSelectionCards<T>(
  operate: Operation,
  scope: CardScope,
): Promise<CardList<T>> {
  let listed: CardIds | CardList<T>
  try {
    listed = (await operate('workflow-cards', '', { ...scope, idsOnly: true })) as
      | CardIds
      | CardList<T>
  } catch (error) {
    const timeout = hostTimeoutMessage(error)
    if (timeout === undefined) throw error
    throw new Error(`workflow-cards: 0 of unknown cards read: ${timeout}`, { cause: error })
  }
  // Older installed scripts return the combined card facts.
  if (!('ids' in listed)) return listed
  const { ids, listedCards, ...selection } = listed
  const cards = await readCardGroups<T>(operate, 'workflow-cards', ids, {
    listedIds: true,
    listedCards,
    ...(scope.factoryFacts !== undefined && { factoryFacts: scope.factoryFacts }),
  })
  return { ...selection, cards }
}

export interface SelectInput {
  workflow: string
  root: string
  engine: string
  config?: string | undefined
  status?: string | undefined
  parallel?: number | undefined
  noResume?: boolean | undefined
}

type Row = {
  id: string
  title?: string | null
  body: string
  labels: readonly string[]
  closed: boolean
  boardState: string | null
  boardError?: string
  error?: string
  assignees?: readonly string[]
}

const priorityOf = (body: string) => {
  const found = /^\s*(?:-\s+)?(?:\*\*Priority:?\*\*:?|Priority:)\s*P(\d+)\b/im.exec(body)?.[1]
  return found === undefined ? undefined : Number(found)
}

function statusFlag(value: string | undefined) {
  const status = value?.split(',').map(part => part.trim())
  if (status?.some(one => !CARD_STATES.some(state => state === one)))
    throw new Error(`invalid --status: use ${CARD_STATES.join(', ')}`)
  return status === undefined ? {} : { status }
}

const exclusion = (
  row: Row,
  run: 'new' | 'done' | 'unfinished',
  input: SelectInput,
  accepted: boolean,
) => {
  if (row.error !== undefined || row.title === undefined) return row.error ?? 'card unreadable'
  if (row.closed) return 'card closed'
  if (run === 'done') return 'workflow already complete'
  // #830: an unfinished run resumes whatever the card's status
  if (run === 'unfinished') return input.noResume ? 'unfinished run (--no-resume)' : undefined
  return accepted ? undefined : 'selection filter'
}

/** ADR-043: unfinished runs first, Review before In Progress, Ready, Draft. */
const resumeFirst = <T extends { resume: boolean; status?: CardState }>(ordered: T[]) => {
  const rank = (card: T) => (card.status === undefined ? -1 : CARD_STATES.indexOf(card.status))
  return [
    ...ordered.filter(card => card.resume).sort((a, b) => rank(b) - rank(a)),
    ...ordered.filter(card => !card.resume),
  ]
}

function pick(project: Project, input: SelectInput, rows: Row[]) {
  const { workflow } = workflowDefinition(project, input.workflow, input.engine)
  const configuration = workflowConfiguration(project, {
    workflow: workflow.name,
    engine: input.engine,
    flag: input.config,
    labels: [],
  })?.configuration
  const selection = effectiveSelection(
    workflow.select,
    configuration?.select,
    statusFlag(input.status),
  )
  const authority = controlStateScript(project)
  const excluded: { id: string; reason: string }[] = []
  const state = (id: string) => {
    const run = sessionRun(project.main, `${workflow.name}-${id}`)
    if (!run.files.existsSync(join(run.dir, STATE_FILE))) return 'new'
    return completedRun({ files: run.files, dir: run.dir }, { card: id, workflow: workflow.name })
      ? 'done'
      : 'unfinished'
  }
  const kept = rows.flatMap(row => {
    const run = state(row.id)
    const status = sessionCardStatus(authority, project.main, row as never) as CardState | null
    const facts: CardFacts = { ...row, ...(status && { status }) }
    const reason = exclusion(row, run, input, selection.accepts(facts))
    if (reason !== undefined) {
      excluded.push({ id: row.id, reason })
      return []
    }
    const priority = priorityOf(row.body)
    return [
      {
        id: row.id,
        title: row.title ?? '',
        ...(status && { status }),
        ...(priority !== undefined && { priority }),
        resume: run === 'unfinished',
      },
    ]
  })
  return { name: workflow.name, excluded, cards: resumeFirst(orderCards(kept, selection.order)) }
}

/** Session twin of `pair-cli run <workflow> --root`: same filter, order and blocked-by graph. */
export async function selectCards(project: Project, input: SelectInput) {
  const scripts = workflowScripts(project)
  const operate: Operation = (action, card, data) =>
    runWorkflowOperation(runHostProcess, () => scripts, project.main, { action, card, data })
  const { cards: rows } = await readSelectionCards<Row>(operate, { root: input.root })
  const { name, excluded, cards } = pick(project, input, rows)
  const deps = await readCardGroups<{ id: string; prerequisites: string[]; error?: string }>(
    operate,
    'workflow-dependencies',
    cards.map(card => card.id),
  )
  const facts = new Map(deps.map(row => [row.id, row]))
  const withDeps = cards.map(card => ({
    ...card,
    prerequisites: facts.get(card.id)?.prerequisites ?? [],
  }))
  const graph = dependencyGraph(withDeps)
  const selected = new Set(withDeps.map(card => card.id))
  return {
    workflow: name,
    root: input.root,
    mode: 'in-session',
    parallel: input.parallel ?? 1,
    cards: withDeps.map(card => ({
      id: card.id,
      title: card.title,
      ...(card.status && { status: card.status }),
      runId: `${name}-${card.id}`,
      resume: card.resume,
      blockedBy: blockedBy(card, selected, () => false),
      outside: graph.get(card.id)?.outside ?? [],
      ...(facts.get(card.id)?.error && { error: facts.get(card.id)?.error }),
    })),
    excluded,
    ...(withDeps.length === 0 && { message: 'none selected' }),
  }
}

/** Flag validation for the `select` command. */
export function selectFromFlags(
  project: Project,
  workflow: string,
  values: Partial<Record<'card' | 'root' | 'engine' | 'config' | 'status' | 'parallel', string>> & {
    'no-resume'?: boolean
  },
  required: (name: string, value: string | undefined) => string,
) {
  if (values['card'] !== undefined) throw new Error('--root cannot be combined with --card')
  const parallel = values['parallel'] === undefined ? undefined : Number(values['parallel'])
  if (parallel !== undefined && !(Number.isInteger(parallel) && parallel > 0))
    throw new Error('--parallel must be a positive integer')
  const text = (key: keyof typeof values) => values[key] as string | undefined
  return selectCards(project, {
    workflow,
    root: required('root', text('root')),
    engine: required('engine', text('engine')),
    config: text('config'),
    status: text('status'),
    parallel,
    noResume: values['no-resume'] === true,
  })
}
