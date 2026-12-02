import { readFileSync } from 'node:fs'
import { resolve as resolveTestDir } from 'node:path'
import { join } from 'node:path'
import { validate } from '../../src/validate'

const TEST_DIR = resolveTestDir(__dirname, '..')

describe('grammar reference worked example (#717 AC-9)', () => {
  const doc = readFileSync(
    join(
      TEST_DIR,
      '../../knowledge-hub/dataset/.pair/knowledge/guidelines/collaboration/automation/workflow-grammar.md',
    ),
    'utf8',
  )
  const example = (file: string) =>
    new RegExp('```yaml\\n# ' + file.replace(/[./]/g, '\\$&') + '\\n([\\s\\S]*?)```').exec(
      doc,
    )?.[1] ?? ''

  it('has the two sections', () => {
    expect(doc).toContain('## Customize a workflow')
    expect(doc).toContain('## Project kinds')
  })

  it('validates the example kind and workflow', () => {
    const kind = example('.pair/adoption/tech/kinds/security-scan.yaml')
    const workflow = example('.pair/adoption/tech/workflows/scan.yaml')
    const found = { text: kind, file: 'kinds/security-scan.yaml' }
    const result = validate(workflow, 'scan.yaml', {
      skillExists: () => true,
      gateKeys: [],
      launchInputs: ['card'],
      isSafeText: () => true,
      projectKind: name => (name === 'security-scan' ? found : undefined),
    })
    expect(kind).not.toBe('')
    expect(result.errors).toEqual([])
  })
})
