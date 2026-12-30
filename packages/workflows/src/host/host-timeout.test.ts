import { expect, it } from 'vitest'
import { hostTimeoutMessage } from './host-timeout'

it.each([
  ['a thrown string', 'host command timed out after 180000ms'],
  ['an unrelated operation', new Error('lookup: host command timed out after 180000ms')],
])('#940 AC3 ignores %s when recognizing host timeouts', (_label, error) => {
  expect(hostTimeoutMessage(error)).toBeUndefined()
})
