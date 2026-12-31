import { limitReached } from '.'

// #921 AC1, AC2 — the host resolves the earlier of stop-at and start + max-duration.
it.each([
  [99, 9, undefined],
  [100, 9, 'window-end'],
  [101, 0, 'window-end'],
  [99, 10, 'budget-reached'],
  [99, 12, 'budget-reached'],
] as const)('checks the run window at %i ms and %i tokens', (now, spent, reason) => {
  expect(limitReached(now, spent, { deadlineMs: 100, tokenBudget: 10 })).toBe(reason)
})

it('#921 leaves an unlimited run alone', () => {
  expect(limitReached(100, 10, {})).toBeUndefined()
})
