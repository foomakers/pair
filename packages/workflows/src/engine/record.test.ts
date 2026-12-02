import { next, record, start, type RunDirectory } from '.'
import { createMemoryFiles } from './memory-files'

const QUICK = `version: 1
name: quick
steps:
  implement:
    kind: implement
    with:
      gates: [quality-gate]
  review:
    kind: review
`
const SOURCE = { text: QUICK, file: 'workflows/quick.yaml' }
const DIR = '/main/.pair/working/runs/quick-627'
const HEAD = 'a'.repeat(40)
const IMPLEMENTED = {
  status: 'ok',
  summary: 'PR opened',
  branch: 'feature/US-627-x',
  pr: 12,
  head: HEAD,
}

function open(): RunDirectory & { files: ReturnType<typeof createMemoryFiles> } {
  return { files: createMemoryFiles(), dir: DIR }
}

describe('engine: handoff storage (#698 AC-3)', () => {
  const handoff = `# Notes\n\n${'word '.repeat(797)}last`
  const path = `${DIR}/steps/implement/handoff.md`

  it.each([800, 801])('records an ok step with a %i-word handoff', async words => {
    const run = open()
    await start(run, SOURCE, { card: '627' })
    await next(run)
    const result = await record(run, 'implement', {
      ...IMPLEMENTED,
      handoff: words === 800 ? handoff : `${handoff} overflow`,
    })

    expect(result.status).toBe('ok')
    const stored = run.files.readFileSync(path)
    expect(stored).toContain(handoff)
    if (words === 800) expect(stored.trimEnd()).toBe(handoff)
    else {
      expect(stored).not.toContain('overflow')
      expect(stored.slice(handoff.length)).toMatch(/\btruncated\b/i)
    }
  })
})
