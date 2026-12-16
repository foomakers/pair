import { describe, expect, it } from 'vitest'
import { explained } from '../../src/cli/telemetry-read'
import { start } from '../../src/engine'
import { createMemoryFiles } from '../../src/engine/memory-files'
import { runSteps, type StepEvent, type WorkflowHost } from '../../src/host'

const DIR = '/main/.pair/working/runs/quick-845'
const HEAD = 'a'.repeat(40)
const fenced = (value: unknown) => `Done.\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
const IMPLEMENTED = fenced({ status: 'ok', summary: 'x', branch: 'b', pr: 12, head: HEAD })
const REVIEWED = fenced({
  status: 'ok',
  summary: 'x',
  verdict: 'approved',
  reportPath: '.pair/working/reviews/report.md',
  reviewedHead: HEAD,
  findings: [],
})
const TEXT = `version: 1
name: quick
steps:
  implement: { kind: implement }
  review: { kind: review }
  fix: { kind: fix, when: { output: review.verdict, is: [changes-requested] } }
  merge: { kind: generic, skill: x, when: { output: implement.nothing, is: [yes] } }
`

describe('decision views (#845 AC-4)', () => {
  it('gives monitor and report the same text for a false guard and a missing output', async () => {
    const events: StepEvent[] = []
    const host: WorkflowHost = {
      files: createMemoryFiles(),
      style: 'slash',
      isSafeText: text => !text.includes('`') && !text.includes('\n'),
      launch: async step => ({
        final: step.uses === 'pair-process-implement' ? IMPLEMENTED : REVIEWED,
      }),
      report: event => void events.push(event),
    }
    await start(
      { files: host.files, dir: DIR },
      { text: TEXT, file: 'quick.yaml' },
      { card: '845' },
    )
    await runSteps(host, DIR, { host: 'pair-run', settings: () => ({ engine: 'claude' }) })
    const rows = host.files
      .readFileSync(`${DIR}/telemetry.jsonl`)
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
      .filter(row => row.type === 'step' && row.status === 'skipped')
    const monitor = events.filter(one => one.state === 'skipped')
    expect(monitor.map(one => one.step)).toEqual(['fix', 'merge'])
    expect(monitor.map(one => one.detail)).toEqual(rows.map(row => explained(row).explain))
    expect(monitor[0]?.detail).toContain('when false')
    expect(monitor[1]?.detail).toContain('when unknown')
    expect(monitor[1]?.detail).toContain('missing')
  })
})
