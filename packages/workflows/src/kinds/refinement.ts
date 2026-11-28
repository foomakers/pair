import type { StepKind } from './kind'

const inputs = {
  type: 'object',
  required: ['card'],
  properties: { card: { type: 'string', description: 'The card to prepare.' } },
} as const

const boardStatus = {
  type: 'string',
  description:
    'The current literal board status read from the card before the host transitions it.',
} as const

export const refineStory: StepKind = {
  name: 'refine-story',
  defaultInteractive: false,
  defaultContext: 'handoff',
  defaultSkill: 'pair-process-refine-story',
  inputs,
  outputs: {
    type: 'object',
    required: ['boardStatus', 'openQuestions'],
    properties: {
      boardStatus,
      riskTag: {
        type: 'string',
        description: 'The risk label on the card; required when classification is enabled.',
      },
      openQuestions: { type: 'array', items: { type: 'string' } },
    },
  },
  with: {
    type: 'object',
    additionalProperties: false,
    properties: {
      mode: { enum: ['interactive', 'autonomous'] },
      classify: { type: 'boolean', description: 'Run embedded classification. Default: true.' },
    },
  },
  returns: { 'needs-decision': 'A question requires a product decision.' },
}

export const planTasks: StepKind = {
  name: 'plan-tasks',
  defaultInteractive: false,
  defaultContext: 'handoff',
  defaultSkill: 'pair-process-plan-tasks',
  inputs,
  outputs: {
    type: 'object',
    required: ['boardStatus', 'tasks'],
    properties: { boardStatus, tasks: { type: 'integer', minimum: 1 } },
  },
  with: { type: 'object', additionalProperties: false, properties: {} },
  returns: { 'needs-decision': 'The task breakdown needs a product decision.' },
}
