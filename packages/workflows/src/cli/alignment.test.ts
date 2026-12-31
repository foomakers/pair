import { describe, expect, it } from 'vitest'
import { QuotaParkedError } from '../diagnosis'
import type { StepLaunch } from '../engine/types'
import { verifyAlignment, type AlignmentFacts } from './alignment'

describe('alignment quota pause (#922 AC1)', () => {
  it('preserves a quota pause during approval target verification', async () => {
    const head = 'a'.repeat(40)
    const facts: AlignmentFacts = {
      pr: 1,
      ref: 'feature/x',
      expectedHead: head,
      baseRef: 'main',
      baseSha: 'b'.repeat(40),
      remote: 'origin',
      repository: 'owner/repo',
    }
    const final =
      '```json\n' +
      JSON.stringify({
        status: 'ok',
        summary: 'unchanged',
        result: 'unchanged',
        handoff: JSON.stringify({ status: 'unchanged', head }),
      }) +
      '\n```'
    const pause = new QuotaParkedError(Date.now() + 60_000, 1)
    const step = { inputs: { card: '922' } } as StepLaunch
    await expect(
      verifyAlignment(
        async () => {
          throw pause
        },
        step,
        facts,
        final,
      ),
    ).rejects.toBe(pause)
  })
})
