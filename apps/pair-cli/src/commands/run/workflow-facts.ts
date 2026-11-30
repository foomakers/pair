import { join } from 'node:path'
import type { FileSystemService } from '@pair/content-ops'
import type { Config } from '#registry'
import { canCommentOnCard } from '@pair/workflows/cli'
import type { Assignment, StepLaunch } from '@pair/workflows'
import {
  assignCard,
  defaultSkillPaths,
  skillsLayout,
  runWorkflowOperation,
  stepFacts,
  type HostOperation,
} from '@pair/workflows/cli'
import { runHostProcess } from './host-process'

export { canCommentOnCard }

export const workflowOperation = (
  scriptDir: () => string,
  cwd: string,
  request: Parameters<HostOperation>[0],
) => runWorkflowOperation(runHostProcess, scriptDir, cwd, request)

export const assignWorkflowCard = (
  scriptDir: () => string,
  cwd: string,
  card: string,
  assign: Assignment,
) => assignCard(request => workflowOperation(scriptDir, cwd, request), card, assign, console.log)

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
