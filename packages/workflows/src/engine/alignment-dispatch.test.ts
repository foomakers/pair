import { buildMessage, checkAgentResult } from '../dispatch'
import { kindByName } from '../kinds'
import { next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

// #752 AC3/AC4: the dispatched skill must return a routeable result; failures stop the run.
const source = {
  file: 'alignment.yaml',
  text: `version: 1
name: alignment
steps:
  align: { kind: generic, skill: pair-capability-align-pr }
  revalidate:
    kind: generic
    skill: check
    when: { output: align.result, is: [updated] }
`,
}

describe('alignment dispatch envelope (#752)', () => {
  it.each([
    ['updated', 'ok', ['revalidate']],
    ['unchanged', 'ok', []],
    ['conflict', 'failed', []],
    ['error', 'failed', []],
  ])('accepts and routes %s through the dispatched result', async (outcome, status, ready) => {
    const run: RunDirectory = { files: createMemoryFiles(), dir: '/runs/752-dispatch' }
    await start(run, source, { card: '752' })
    const launch = (await next(run)).ready[0]!
    const message = buildMessage(launch, kindByName.generic, {
      style: 'instruction',
      isSafeText: () => true,
    })
    expect(message).toContain('pair-capability-align-pr')
    const final = `\`\`\`json\n${JSON.stringify({ status, summary: outcome, result: outcome })}\n\`\`\``
    const checked = checkAgentResult(final, kindByName.generic)
    expect(checked.valid).toBe(true)
    await record(run, 'align', checked.result, final)
    const after = await next(run)
    expect(after.ready.map(step => step.id)).toEqual(ready)
    if (status === 'failed') expect(after.run).not.toBe('running')
    if (outcome === 'unchanged')
      expect(after.skipped).toEqual([{ id: 'revalidate', kind: 'generic' }])
  })
})
