import {
  pendingBoardStatus,
  type CardFacts,
  type Configuration,
  type FactoryCard,
  type effectiveSelection,
  type factorySelectionFacts,
} from '@pair/workflows'
import { readCardGroups, readSelectionCards } from '@pair/workflows/cli'
import { workflowOperation, workflowScripts } from './workflow-facts'
import type { FileSystemService } from '@pair/content-ops'
import type { Config } from '#registry'
import {
  MACROSTATES,
  readStateMapping,
  resolveControlState,
  resolveMacrostate,
} from './card-readiness'

type Platform = {
  fs: FileSystemService
  project: Config
  cwd: string
  main: string
  signal?: AbortSignal
  effective?: Configuration | undefined
  /** A batch's configuration of one card. */
  effectiveOf?: (card: string) => Configuration | undefined
}

export interface WorkflowCard
  extends CardFacts,
    Pick<FactoryCard, 'cardType' | 'ancestors' | 'dependenciesClosed' | 'factErrors'> {
  readonly id: string
  readonly body: string
  readonly title: string
  readonly boardState: string | null
  readonly boardError?: string
  readonly closed: boolean
  readonly stateReason?: string | null
  readonly created?: string
  readonly priority?: number
  readonly prerequisites: readonly string[]
  readonly uncertain?: string
  readonly error?: string
}

export interface WorkflowScope {
  readonly cards?: readonly string[]
  readonly root?: string
  readonly filter?: string
  readonly assignee?: string
  readonly factoryFacts?: Readonly<ReturnType<typeof factorySelectionFacts>>
}

type DependencyFacts = Pick<WorkflowCard, 'id' | 'prerequisites' | 'uncertain' | 'error'>
export interface WorkflowSelection {
  readonly cards: readonly WorkflowCard[]
  readonly assignee?: string
  readonly readMerged?: (ids: readonly string[]) => Promise<readonly string[]>
  readonly readClosed?: (ids: readonly string[]) => Promise<readonly string[]>
  readonly readDependencies?: (ids: readonly string[]) => Promise<readonly DependencyFacts[]>
}

export type SelectionRun = { files: FileSystemService; dir: string; workflow: string; main: string }

export function selectionBoardError(
  card: WorkflowCard,
  selection: ReturnType<typeof effectiveSelection>,
): string | undefined {
  return !card.closed && card.boardError !== undefined && selection.needsStatus(card)
    ? card.boardError
    : undefined
}

/** Match current scope, allowing unfinished refinement to retain its original status. */
export function matchesWorkflowCard(
  card: WorkflowCard,
  accepts: (facts: CardFacts) => boolean,
  run?: SelectionRun,
): boolean {
  if (card.closed) return false
  if (accepts(card)) return true
  const pending = run && pendingWorkflowCard(card, run)
  return pending !== undefined && accepts(pending)
}

/** Selection facts from before the Ready transition, with labels and assignees still current. */
export function pendingWorkflowCard(
  card: WorkflowCard,
  run: SelectionRun,
): WorkflowCard | undefined {
  const statusIndex = MACROSTATES.findIndex(state => state === card.status)
  if (card.closed || statusIndex < MACROSTATES.indexOf('Ready')) return undefined
  const mapping = readStateMapping(run.files, run.main)
  // Refinement can complete the DoR before returning a result, while the board is still Draft.
  const draft =
    card.status === 'Ready' &&
    card.boardState !== null &&
    resolveMacrostate(card.boardState, mapping) === 'Draft'
      ? card.boardState
      : undefined
  const previous = pendingBoardStatus(run, { card: card.id, workflow: run.workflow }, draft)
  if (previous === undefined) return undefined
  const status = resolveMacrostate(previous, mapping)
  return status === undefined ? undefined : { ...card, status }
}

const unreadableCard = {
  labels: [],
  boardState: null,
  closed: false,
  title: '',
  body: '',
  prerequisites: [],
}

async function readPlatform<T>(
  at: Platform,
  action: string,
  card: string,
  data?: unknown,
): Promise<T> {
  const locate = () => workflowScripts(at.fs, at.project, at.main)
  const result = await workflowOperation(
    locate,
    at.cwd,
    { action, card, data, ...(at.signal && { signal: at.signal }) },
    at.effective,
  )
  const error = (result as { error?: string }).error
  if (error !== undefined) throw new Error(error)
  return result as T
}

async function readMergedCards(at: Platform, ids: readonly string[]): Promise<string[]> {
  const locate = () => workflowScripts(at.fs, at.project, at.main)
  const merged: string[] = []
  for (const card of ids) {
    try {
      if (
        (await workflowOperation(
          locate,
          at.cwd,
          { action: 'linked-pr-merged', card, ...(at.signal && { signal: at.signal }) },
          at.effectiveOf?.(card) ?? at.effective,
        )) === true
      )
        merged.push(card)
    } catch (error) {
      at.signal?.throwIfAborted()
      console.log(
        `  Warning: could not confirm the merge of card #${card}: ${(error as Error).message}`,
      )
    }
  }
  return merged
}

export async function readWorkflowCards(
  at: Platform,
  scope: WorkflowScope,
): Promise<WorkflowSelection> {
  const operate = (action: string, card: string, data?: unknown) =>
    readPlatform(at, action, card, data)
  const output = await readSelectionCards<
    Omit<WorkflowCard, 'prerequisites'> | { id: string; error: string }
  >(operate, {
    cards: scope.cards?.join(','),
    root: scope.root,
    filter: !scope.cards && !scope.root ? scope.filter : undefined,
    assignee: scope.assignee === '@me' ? '@me' : undefined,
    factoryFacts: scope.factoryFacts,
  })
  const mapping = readStateMapping(at.fs, at.main)
  return {
    ...output,
    readClosed: async ids => {
      const cards = await readCardGroups<Pick<WorkflowCard, 'id' | 'closed'>>(
        operate,
        'workflow-cards',
        ids,
      )
      return [...new Set(cards.filter(card => card.closed).map(card => card.id))]
    },
    readMerged: ids => readMergedCards(at, ids),
    readDependencies: ids => readCardGroups<DependencyFacts>(operate, 'workflow-dependencies', ids),
    cards: output.cards.map(card => {
      if (!('title' in card)) return { ...unreadableCard, ...card }
      const { macrostate } = resolveControlState(
        { title: card.title ?? '', body: card.body, boardState: card.boardState ?? undefined },
        mapping,
      )
      const priority = /^\s*(?:-\s+)?(?:\*\*Priority:?\*\*:?|Priority:)\s*P(\d+)\b/im.exec(
        card.body,
      )?.[1]
      return {
        prerequisites: [],
        ...card,
        ...(macrostate && { status: macrostate }),
        ...(priority !== undefined && { priority: Number(priority) }),
      }
    }),
  }
}

export async function readWorkflowPrHead(at: Platform, pr: number): Promise<string> {
  return (await readPlatform<{ head: string }>(at, 'workflow-pr-head', String(pr))).head
}

export async function readWorkflowPrLabels(at: Platform, pr: number): Promise<readonly string[]> {
  return (await readPlatform<{ labels: readonly string[] }>(at, 'pr-labels', String(pr))).labels
}

export function readWorkflowCard(at: Platform, card: string) {
  return readPlatform<
    Pick<WorkflowCard, 'title' | 'closed' | 'body' | 'labels' | 'boardState' | 'boardError'>
  >(at, 'workflow-card', card)
}
