import type { StepKind } from './kind'

export const classify: StepKind = {
  name: 'classify',
  defaultInteractive: false,
  defaultContext: 'handoff',
  defaultSkill: 'pair-capability-classify',
  inputs: {
    type: 'object',
    required: ['card'],
    properties: {
      card: { type: 'string', description: 'The card to classify.' },
      pr: { type: 'integer', description: 'The pull request to classify.' },
    },
  },
  outputs: {
    type: 'object',
    required: ['tier'],
    properties: {
      tier: { enum: ['green', 'yellow', 'red'], description: 'The assigned risk tier.' },
    },
  },
  with: { type: 'object', additionalProperties: false, properties: {} },
  returns: { blocked: 'A required fact, permission or resource is unavailable.' },
}
