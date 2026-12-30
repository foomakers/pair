import { CHECK_NAMES } from '../checks'
import type { StepKind } from './kind'

export const gate: StepKind = {
  name: 'gate',
  defaultInteractive: false,
  defaultContext: 'handoff',
  host: true,
  inputs: {
    type: 'object',
    required: ['card'],
    properties: {
      card: { type: 'string', description: 'The card.' },
      pr: { type: 'integer', description: 'The pull request, for the checks that read it.' },
      head: { type: 'string', description: 'The head the earlier steps produced.' },
      reviewedHead: { type: 'string', description: 'The head verified by the review step.' },
    },
  },
  outputs: {
    type: 'object',
    properties: {
      result: {
        enum: ['update-required', 'current'],
        description: 'Whether repository policy requires updating the base.',
      },
      gatedHead: {
        type: 'string',
        pattern: '^[0-9a-f]{40}$',
        description: 'Head verified by a passing head-unchanged check, when present.',
      },
    },
  },
  with: {
    type: 'object',
    additionalProperties: false,
    properties: {
      gates: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Entries run in the card worktree, in order: a key of the Custom Gate Registry, `target:<name>` (the registry rows of that target) or `command:<shell line>`.',
      },
      checks: {
        type: 'array',
        items: { enum: CHECK_NAMES },
        description: `Ready-made checks: ${CHECK_NAMES.join(', ')}.`,
      },
      'timeout-minutes': {
        type: 'integer',
        minimum: 1,
        description: 'How long `ci-green` waits. Default 30.',
      },
      'command-timeout-minutes': {
        type: 'integer',
        minimum: 1,
        maximum: 120,
        description:
          'How long each gate command may run (1–120 minutes). Falls back to `PAIR_GATE_TIMEOUT_MS`, then 10 minutes.',
      },
    },
  },
  returns: {},
}
