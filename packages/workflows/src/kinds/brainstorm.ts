import type { StepKind } from './kind'

export const brainstorm: StepKind = {
  name: 'brainstorm',
  defaultInteractive: true,
  defaultContext: 'handoff',
  defaultSkill: 'pair-process-brainstorm',
  inputs: {
    type: 'object',
    required: ['card'],
    properties: { card: { type: 'string', description: 'The root card for discovery.' } },
  },
  outputs: {
    type: 'object',
    required: ['cards'],
    properties: { cards: { type: 'array', items: { type: 'string' } } },
  },
  with: { type: 'object', additionalProperties: false, properties: {} },
  returns: {
    failed: 'Brainstorming fails.',
    blocked: 'A required fact, permission or resource is unavailable.',
    'needs-decision': 'A product decision is needed.',
  },
}
