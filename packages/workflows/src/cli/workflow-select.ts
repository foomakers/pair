import { join } from 'node:path'
import { completedRun, STATE_FILE } from '../engine'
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
import { runWorkflowOperation } from './workflow-facts'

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

/** Session twin of `pair-cli run <workflow> --root`: same filter, order and blocked-by graph. */
export async function selectCards(project: Project, input: SelectInput) {
  const definition = workflowDefinition(project, input.workflow, input.engine)
  const { workflow } = definition
  const scripts = workflowScripts(project)
  const operate = (action: string, data: unknown) =>
    runWorkflowOperation(runHostProcess, () => scripts, project.main, { action, card: '', data })
  const { cards: rows } = (await operate('workflow-cards', { root: input.root })) as {
    cards: Row[]
  }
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
  const runOf = (id: string) => sessionRun(project.main, `${workflow.name}-${id}`)
  const state = (id: string) => {
    const run = runOf(id)
    if (!run.files.existsSync(join(run.dir, STATE_FILE))) return 'new'
    return completedRun({ files: run.files, dir: run.dir }, { card: id, workflow: workflow.name })
      ? 'done'
      : 'unfinished'
  }
  const kept = rows.flatMap(row => {
    if (row.error !== undefined || row.title === undefined) {
      excluded.push({ id: row.id, reason: row.error ?? 'card unreadable' })
      return []
    }
    const run = state(row.id)
    const status = sessionCardStatus(authority, project.main, row as never) as CardState | null
    const facts: CardFacts = { ...row, ...(status && { status }) }
    const reason = row.closed
      ? 'card closed'
      : run === 'done'
        ? 'workflow already complete'
        : run === 'unfinished'
          ? input.noResume
            ? 'unfinished run (--no-resume)'
            : undefined // #830: an unfinished run resumes whatever the card's status
          : selection.accepts(facts)
            ? undefined
            : 'selection filter'
    if (reason !== undefined) {
      excluded.push({ id: row.id, reason })
      return []
    }
    const priority = priorityOf(row.body)
    return [
      {
        id: row.id,
        title: row.title,
        ...(status && { status }),
        ...(priority !== undefined && { priority }),
        resume: run === 'unfinished',
      },
    ]
  })
  const ordered = orderCards(kept, selection.order)
  const rank = (card: { status?: CardState }) =>
    card.status === undefined ? -1 : CARD_STATES.indexOf(card.status)
  // ADR-043: unfinished runs first, Review before In Progress, Ready, Draft.
  const resumeFirst = [
    ...ordered.filter(card => card.resume).sort((a, b) => rank(b) - rank(a)),
    ...ordered.filter(card => !card.resume),
  ]
  const deps = resumeFirst.length
    ? ((await operate('workflow-dependencies', {
        cards: resumeFirst.map(card => card.id).join(','),
      })) as {
        id: string
        prerequisites: string[]
        error?: string
      }[])
    : []
  const facts = new Map(deps.map(row => [row.id, row]))
  const withDeps = resumeFirst.map(card => ({
    ...card,
    prerequisites: facts.get(card.id)?.prerequisites ?? [],
  }))
  const graph = dependencyGraph(withDeps)
  const selected = new Set(withDeps.map(card => card.id))
  const parallel = input.parallel ?? 1
  return {
    workflow: workflow.name,
    root: input.root,
    mode: 'in-session',
    parallel,
    cards: withDeps.map(card => ({
      id: card.id,
      title: card.title,
      ...(card.status && { status: card.status }),
      runId: `${workflow.name}-${card.id}`,
      resume: card.resume,
      blockedBy: blockedBy(card, selected, () => false),
      outside: graph.get(card.id)?.outside ?? [],
      ...(facts.get(card.id)?.error && { error: facts.get(card.id)?.error }),
    })),
    excluded,
    ...(withDeps.length === 0 && { message: 'none selected' }),
  }
}
