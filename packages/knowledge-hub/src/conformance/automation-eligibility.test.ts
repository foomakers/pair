import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

// automation-policy.md documents the two sections of `tech/automation.md` that
// still have a reader: `## Publish-PR Hooks` (publish-pr) and `## Harness` (setup-harness).
const AUTOMATION = join(
  __dirname,
  '../../dataset/.pair/knowledge/guidelines/collaboration/automation',
)
const policy = readFileSync(join(AUTOMATION, 'automation-policy.md'), 'utf-8')
const readme = readFileSync(join(AUTOMATION, 'README.md'), 'utf-8')

describe('automation-policy.md', () => {
  it('documents `## Publish-PR Hooks` with pre-publish and post-publish', () => {
    expect(policy).toContain('## Publish-PR Hooks')
    expect(policy).toContain('`pre-publish`')
    expect(policy).toContain('`post-publish`')
  })

  it('documents `## Harness` as a support list, never a pinned harness, with a zero-configuration default', () => {
    const section = policy.slice(policy.indexOf('## Harness'))
    expect(section).toContain('never what to use')
    expect(section).toContain('pi, opencode, claude-code')
    expect(section).toMatch(/every harness in the framework is presumed supported/)
  })

  it('is indexed by the automation README, which links only files that exist', () => {
    expect(readme).toContain('(automation-policy.md)')
    for (const [, target] of readme.matchAll(/\]\(([\w-]+\.md)\)/g))
      expect(() => readFileSync(join(AUTOMATION, target!))).not.toThrow()
  })
})
