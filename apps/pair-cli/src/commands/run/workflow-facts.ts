import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import type { Config } from '#registry'
import { canCommentOnCard } from '@pair/workflows/cli'
import type { Configuration, StepLaunch } from '@pair/workflows'
import {
  configuredHostTimeout,
  defaultSkillPaths,
  HostQuotaError,
  skillsLayout,
  runWorkflowOperation,
  stepFacts,
  type HostOperation,
  type HostProcess,
} from '@pair/workflows/cli'
import { runHostProcess } from './host-process'
import { activeQuotaReset, resumeAfterQuota } from './workflow-pool'

export { canCommentOnCard }

type Request = Parameters<HostOperation>[0]

function confirmedLabels(view: unknown, data: unknown) {
  const labels = (view as { labels?: string[] } | null)?.labels
  if (!Array.isArray(labels) || !labels.every(label => typeof label === 'string')) return
  const { add, remove } = data as { add: string[]; remove: string[] }
  const current = new Set(labels.map(label => label.toLowerCase()))
  const has = (label: string) => current.has(label.toLowerCase())
  if (!add.every(has) || remove.some(has)) return
  return { added: add, removed: remove, error: null }
}

function confirmsComment(rows: unknown, data: unknown) {
  const { marker, body } = data as { marker: string; body: string }
  if (!Array.isArray(rows) || !rows.every(row => typeof row?.body === 'string')) return false
  const matches = rows.filter(row => row.body.includes(marker))
  const text = body.replace(/^\uFEFF/, '')
  const full = text.split('\n', 1)[0]?.trim() === marker ? text : `${marker}\n${text}`
  return matches.length === 1 && matches[0].body === full
}

/** Verify the write after reset. Only a confirmed merge can proceed to closure. */
async function reconcileWrite(
  { action, card, data }: Request,
  call: HostOperation,
  error: unknown,
) {
  if (action === 'label-card' || action === 'label-pr') {
    const read = action === 'label-card' ? 'workflow-card' : 'pr-labels'
    const confirmed = confirmedLabels(await call({ action: read, card }), data)
    if (confirmed) return confirmed
  }
  if (['comment-on-card', 'approval-notice'].includes(action)) {
    const rows = await call({ action: 'list-card-comments', card })
    if (confirmsComment(rows, data)) return {}
  }
  if (action === 'merge') {
    const input = data as { pr: number; head: string; closureOnly?: boolean }
    const { pr, head } = input
    if (
      !input.closureOnly &&
      (await call({ action: 'merge-resume', card, data: { pr, head } })) === true
    )
      return call({ action, card, data: { ...input, closureOnly: true } })
  }
  throw error
}

export function workflowOperation(
  scriptDir: () => string,
  cwd: string,
  request: Request,
  configuration?: Configuration,
) {
  return workflowOperator(runHostProcess, scriptDir, cwd, configuration)(request)
}

export function workflowOperator(
  process: HostProcess,
  scriptDir: () => string,
  cwd: string,
  configuration?: Configuration,
): HostOperation {
  return request =>
    withQuotaRecovery(request, input =>
      runWorkflowOperation(process, scriptDir, cwd, {
        hostCommandTimeoutMs: configuredHostTimeout(configuration),
        ...input,
      }),
    )
}

async function withQuotaRecovery(request: Request, call: HostOperation) {
  // Preserve quota evidence so the agent recovery path can save the write hold before waiting.
  if (request.action === 'quota') {
    const resetAt = activeQuotaReset()
    if (resetAt !== undefined) throw new HostQuotaError(resetAt, true)
    return call(request)
  }
  let deadline = request.timeout === undefined ? undefined : Date.now() + request.timeout
  return resumeAfterQuota(
    () => {
      if (deadline === undefined) return call(request)
      const timeout = deadline - Date.now()
      if (timeout <= 0) throw new Error('host read budget exhausted')
      return call({ ...request, timeout })
    },
    error => reconcileWrite(request, next => resumeAfterQuota(() => call(next)), error),
    ms => {
      if (deadline !== undefined) deadline += ms
      request.onQuotaWait?.(ms)
    },
  )
}

export const workflowFacts = (scriptDir: () => string, cwd: string, step: StepLaunch) =>
  stepFacts(request => workflowOperation(scriptDir, cwd, request), step)

export function workflowScripts(fs: FileSystemService, config: Config, root: string): string {
  const skill = 'pair-capability-workflow'
  for (const directory of defaultSkillPaths(fs, root, [skillsLayout(config)], skill)) {
    const scripts = join(directory, 'scripts')
    if (fs.existsSync(join(scripts, 'workflow-facts.mjs'))) return scripts
  }
  throw new Error(`skill-missing: ${skill} is not installed under any configured skills target`)
}
