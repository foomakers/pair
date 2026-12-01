import { fileSystemService as fs } from '@pair/content-ops'
import { join } from 'path'
import { expect, it } from 'vitest'

const skills = ['fix-tdd-prepare', 'fix-tdd-validate']
const oldCycleScripts = /cycle-state\.mjs|red-snapshot\.mjs|red-verify|red-spec/

it.each(skills)('#711 business rule 1: %s runs standalone, no old cycle script', skill => {
  const text = fs.readFileSync(join(__dirname, '../../dataset/.skills/workflow', skill, 'SKILL.md'))

  expect(text).not.toMatch(oldCycleScripts)
})
