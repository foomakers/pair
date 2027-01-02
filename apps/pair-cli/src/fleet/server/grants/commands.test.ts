import { expect, it } from 'vitest'
import { grantFor } from './commands'

// #893 T-5. Launch and approval are independent of control.
it.each([
  ['run.start', 'launch'],
  ['run.resume', 'control'],
  ['run.more-rounds', 'control'],
  ['run.cancel', 'control'],
  ['step.retry', 'control'],
  ['question.answer', 'control'],
  ['chat.message', 'control'],
  ['approval.approve', 'approve'],
  ['approval.reject', 'approve'],
  ['unknown', undefined],
  ['run.', undefined],
] as const)('requires the appropriate grant for %s', (type, grant) => {
  expect(grantFor(type)).toBe(grant)
})
