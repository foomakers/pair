import { errorAt, type Step, type Workflow, type WorkflowError } from '../grammar'
import { settingsFor } from '../configuration/settings'
import { kindOf, skillForStep } from '../kinds'
import type { Check, WorkflowSkillContext } from './types'

export const unknownUses: Check = (workflow, step, deps, path) => {
  const name = step.uses ?? ''
  const skill = deps.skillExists(name)
  return [
    errorAt(workflow, [...path, 'uses'], {
      problem: skill ? `'uses' does not name a skill: '${name}'` : `unknown workflow '${name}'`,
      fix: skill
        ? `write skill: ${name}`
        : deps.availableWorkflows?.length
          ? `use one of ${deps.availableWorkflows.join(', ')}`
          : 'add the named workflow',
    }),
  ]
}

// A classify step may run a script or a prompt instead; its source check reports a missing source.
const noSkillErrors: Check = (workflow, step, _deps, path) =>
  step.kind === 'classify'
    ? []
    : [
        errorAt(workflow, path, {
          problem: `a ${step.kind} step has no default skill`,
          fix: "add 'skill' with the skill to run",
        }),
      ]

export const skillErrors: Check = (workflow, step, deps, path) => {
  if (step.uses !== undefined) return unknownUses(workflow, step, deps, path)
  if (step.kind === 'loop' || step.entry || kindOf(step.kind).host === true) return []
  const skill = step.skill ?? kindOf(step.kind).defaultSkill
  if (skill === undefined) return noSkillErrors(workflow, step, deps, path)
  if (deps.deferSkillProbe) return []
  const exists =
    step.skill === undefined ? (deps.defaultSkillExists ?? deps.skillExists) : deps.skillExists
  return skillAvailabilityErrors(workflow, path, skill, {
    exists,
    isSafeText: deps.isSafeText,
    implicit: step.skill === undefined,
  })
}

export function skillAvailabilityErrors(
  workflow: Workflow,
  path: readonly string[],
  skill: string,
  {
    engine,
    exists,
    implicit,
    isSafeText,
  }: {
    engine?: string
    exists: (skill: string) => boolean
    implicit: boolean
    isSafeText: (value: string) => boolean
  },
): WorkflowError[] {
  if (!isSafeText(skill))
    return [
      errorAt(workflow, [...path, 'skill'], {
        problem: 'skill name is not safe to hand to an agent',
        fix: 'use a short, plain skill name',
      }),
    ]
  if (exists(skill)) return []
  return [
    errorAt(workflow, [...path, 'skill'], {
      problem: `skill '${skill}' is not installed${engine === undefined ? '' : ` for engine '${engine}'`}`,
      fix: implicit
        ? 'declare the installed skills target in pair.config.json, or run pair-cli update with the install configuration'
        : "install it, or name an installed skill in 'skill'",
    }),
  ]
}

/** Check the names agents will invoke after the run's configuration has been selected. */
export function checkWorkflowSkills(
  workflow: Workflow,
  { configuration, engine, skillExists, defaultSkill, isSafeText }: WorkflowSkillContext,
): WorkflowError[] {
  const check = (step: Step, path: readonly string[], id: string): WorkflowError[] => {
    if (step.kind === 'loop' || step.entry || kindOf(step.kind).host === true) return []
    const { engine: stepEngine, skill: override } = configuration
      ? settingsFor(configuration, { ...step, id }, workflow.aliases)
      : { engine, skill: undefined }
    const implicit = override === undefined && step.skill === undefined
    const kindDefault = kindOf(step.kind).defaultSkill
    const installed = implicit && kindDefault !== undefined ? defaultSkill(kindDefault) : undefined
    const skill = skillForStep(step, () => installed, override)
    return skill === undefined
      ? []
      : skillAvailabilityErrors(workflow, path, skill, {
          engine: stepEngine,
          implicit,
          isSafeText,
          exists: name => installed !== undefined || skillExists(name, stepEngine),
        })
  }
  return workflow.steps.flatMap(step => [
    ...check(step, ['steps', step.id], step.id),
    ...(step.steps ?? []).flatMap(child =>
      check(child, ['steps', step.id, 'steps', child.id], `${step.id}/${child.id}`),
    ),
  ])
}
