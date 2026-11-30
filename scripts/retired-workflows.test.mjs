import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

test('story 710 removes the old workflows', () => {
  for (const root of ['../.claude/workflows/', '../packages/knowledge-hub/dataset/.workflows/']) {
    for (const removed of [
      'pair-implement-batch.js',
      'pair-implement-batch.test.mjs',
      'pair-analyze-pr-batch.js',
      'pair-analyze-pr-batch.test.mjs',
      'pair-profile-batch-regressions.test.mjs',
      'pair-contracts',
    ]) {
      assert.equal(existsSync(new URL(root + removed, import.meta.url)), false, root + removed)
    }
  }
})
