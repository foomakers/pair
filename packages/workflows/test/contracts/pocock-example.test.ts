import { expect, it } from 'vitest'
import { validate } from '../../src/validate'
import example from '../../../../apps/website/content/examples/pocock-feature.yaml?raw'
import page from '../../../../apps/website/content/docs/guides/matt-pocock-flow.mdx?raw'

// #702 AC-2, AC-6: the YAML in the guide is the example file, and it parses with the current grammar.
it('#702 AC-6: the guide embeds the example file verbatim', () => {
  const blocks = [...page.matchAll(/```yaml\n([\s\S]*?)```/g)].map(m => m[1])
  expect(blocks).toContain(example)
})

it('#702 AC-2: the example validates without errors', () => {
  const result = validate(example, 'pocock-feature.yaml', {
    skillExists: () => true,
    gateKeys: [],
    launchInputs: ['card'],
    isSafeText: () => true,
  })
  expect(result.errors).toEqual([])
})
