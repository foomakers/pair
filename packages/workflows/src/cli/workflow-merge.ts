import type { StepLaunch } from '../engine'
import { addressedSteps, type Workflow } from '../grammar'
import type { StepResult } from '../kinds'
import type { Operation } from './workflow-facts'

const headsCovered = (
  { pr, head, reviewedHead, gatedHead, approvedHead, approvedPr }: StepLaunch['inputs'],
  approval: boolean,
) =>
  reviewedHead === head &&
  gatedHead === head &&
  (!approval || (approvedHead === head && approvedPr === pr))

/** Requires an approval unless the run's frozen `workflow` declares no approval step. */
export function workflowMerge(
  call: Operation,
  root: string,
  { workflow, closureOnly = false }: { workflow?: Workflow; closureOnly?: boolean } = {},
) {
  const approval =
    workflow === undefined || addressedSteps(workflow).some(({ kind }) => kind === 'approval')
  return async (step: StepLaunch): Promise<StepResult> => {
    const { card, pr, head, approvedBy } = step.inputs
    if (
      typeof card !== 'string' ||
      !Number.isSafeInteger(pr) ||
      typeof head !== 'string' ||
      !/^[0-9a-f]{40}$/.test(head) ||
      (approval && typeof approvedBy !== 'string')
    )
      return {
        status: 'failed',
        reason: 'unverified-merge',
        summary: 'Merge needs a PR, head and any declared approval',
      }
    if (!headsCovered(step.inputs, approval))
      return {
        status: 'failed',
        reason: 'head-moved',
        summary: 'Review, gate and any declared approval must cover the merge head',
      }
    return (await call('merge', card, {
      root,
      ...(closureOnly && { closureOnly }),
      pr,
      head,
      ...(approval ? { approvedBy } : { approval: 'none' }),
      method: step.with['method'],
    })) as StepResult
  }
}
