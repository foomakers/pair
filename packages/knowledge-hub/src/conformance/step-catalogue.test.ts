import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import {
  parseStepCatalogue,
  collectHowToGuides,
  collectAllSkillDirs,
  checkStepCatalogue,
  checkStepMarkers,
  STEP_MARKER,
} from '../tools/skills-conformance-check'

// Conformance guard: the step catalogue maps each process step to its how-to guide and executable
// skill; drift in either direction fails `skills:conformance`.

const DATASET = join(__dirname, '../../dataset')
const KB = join(DATASET, '.pair/knowledge')
const CATALOGUE_PATH = join(KB, 'guidelines/technical-standards/ai-development/step-catalogue.md')
const SKILLS_DIR = join(DATASET, '.skills')
const HOW_TO_DIR = join(KB, 'how-to')

const catalogueSource = existsSync(CATALOGUE_PATH) ? readFileSync(CATALOGUE_PATH, 'utf-8') : ''

describe('step catalogue — the unit is the step, not its representation', () => {
  it('ships as a KB file', () => {
    expect(existsSync(CATALOGUE_PATH)).toBe(true)
  })

  it('binds to the real corpus in BOTH directions (no silent drift)', () => {
    const entries = parseStepCatalogue(catalogueSource)
    const errors = checkStepCatalogue(entries, {
      howToGuides: collectHowToGuides(HOW_TO_DIR),
      skillDirs: collectAllSkillDirs(SKILLS_DIR),
    })
    expect(errors).toEqual([])
  })

  it('states that a step with no representation is never proposed', () => {
    expect(catalogueSource.toLowerCase()).toMatch(/unreachable|not executable|no representation/)
  })

  it('scopes itself: a capability that is not a step is outside the catalogue', () => {
    expect(catalogueSource).toMatch(/`\/estimate`|`\/classify`/)
    expect(catalogueSource.toLowerCase()).toMatch(/not a step|outside|never a step/)
  })
})

describe('step markers — every executable representation declares its step id', () => {
  it('carries a marker on each catalogued executable, and on nothing else', () => {
    const entries = parseStepCatalogue(catalogueSource)
    expect(checkStepMarkers(entries, SKILLS_DIR)).toEqual([])
  })

  it('uses a declared marker, not a prose window', () => {
    // Same contract shape as the approval-round marker: attachment is line
    // identity, so a reworded section cannot silently widen the check.
    //
    // Round 7 Minor: this asserted `STEP_MARKER.source` contained the literal
    // 'process-step' — true of a correct marker AND of a broken one (drop the
    // `id=` capture, widen `[a-z0-9-]+` to `.*`: both stay green). Asserted on
    // behaviour instead; each of the three cases below fails under one of those
    // edits.
    expect(STEP_MARKER.exec('<!-- process-step: id=refine-story -->')?.[1]).toBe('refine-story')
    expect(STEP_MARKER.test('This step carries a process-step marker for refine-story.')).toBe(
      false,
    )
    expect(STEP_MARKER.test('<!-- process-step: refine-story -->')).toBe(false)
    expect(STEP_MARKER.test('<!-- process-step: id=Refine Story -->')).toBe(false)
  })
})
