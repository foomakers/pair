import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { validate } from '../../src/validate'
it('validates the nine shipped workflows into the plans recorded before the plan boundary (AC5)', () => {
  const dir = join(__dirname, '../../../../.pair/adoption/tech/workflows')
  const out: Record<string, unknown> = {}
  for (const f of readdirSync(dir)
    .filter(f => f.endsWith('.yaml'))
    .sort()) {
    const name = f.replace('.yaml', '')
    const r = validate(readFileSync(join(dir, f), 'utf8'), join(dir, f), {
      skillExists: n => !readdirSync(dir).includes(n + '.yaml'),
      gateKeys: ['quality-gate', 'smoke-tests', 'seal-check'],
      gateTargets: ['pr', 'increment', 'story', 'branch'],
      launchInputs: ['card', 'pr', 'head', 'branch', 'findings'],
      isSafeText: () => true,
      resolveWorkflow: n => {
        try {
          const file = join(dir, n + '.yaml')
          return { text: readFileSync(file, 'utf8'), file }
        } catch {
          return undefined
        }
      },
    })
    out[name] = {
      workflow: JSON.parse(
        JSON.stringify(r.workflow ?? null)
          .split(dir)
          .join('<workflows>'),
      ),
      errors: r.errors.map(e => ({ ...e, file: e.file.split(dir).join('<workflows>') })),
    }
  }
  expect(out).toEqual(
    JSON.parse(readFileSync(join(__dirname, '__fixtures__/shipped-plans.json'), 'utf8')),
  )
})
