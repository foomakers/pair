import type { StepKind } from './kind'

/** Classifies work with the one source the step declares: a script, a prompt or a skill. */
export const classify: StepKind = {
  name: 'classify',
  defaultInteractive: false,
  defaultContext: 'handoff',
  inputs: {
    type: 'object',
    required: ['card'],
    properties: {
      card: { type: 'string', description: 'The card to classify.' },
      pr: { type: 'integer', description: 'The pull request to classify.' },
      head: { type: 'string', description: 'The pull request head to classify.' },
    },
  },
  outputs: {
    type: 'object',
    description: 'The fields the step declares under `outputs`, stored under the step id.',
  },
  with: { type: 'object', additionalProperties: false, properties: {} },
  returns: {
    failed: 'The classifier reports unsuccessful work.',
    blocked: 'A required fact, permission or resource is unavailable.',
  },
}
