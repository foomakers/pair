import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const publisherPath = '../../dataset/.skills/capability/workflow/scripts/pr-state.mjs'
const { conclude } = await import(publisherPath)
const head = 'a'.repeat(40)
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture({ explicit = 'false', enforcement = 'disabled' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pair-approval-policy-'))
  roots.push(root)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Pair fixture')
  git('config', 'user.email', 'pair-fixture@example.invalid')
  mkdirSync(join(root, '.pair/adoption/tech'), { recursive: true })
  writeFileSync(join(root, '.pair/adoption/tech/way-of-working.md'), '- **Review enforcement**: `' + enforcement + '` fixture\n')
  writeFileSync(join(root, '.pair/adoption/tech/risk-matrix.md'), '## Overrides\n- tier.red.explicit-approval: ' + explicit + '\n')
  git('add', '.pair')
  git('commit', '-qm', 'trusted policy')
  const base = git('rev-parse', 'HEAD')
  return { root, base }
}

function publish(options: {
  base: string
  root: string
  gates?: string
  hostPolicy?: string
  moved?: boolean
  approvals?: { login: string; state: string; head: string; human: boolean }[]
  tier?: string
}) {
  const labels: string[] = []
  const status: string[] = []
  let reads = 0
  const target = { pr: 42, head, base: 'main', baseSha: options.base, author: 'author' }
  const host = {
    checkContext: 'pair-review',
    stateLabels: ['pr-state:to-be-reviewed', 'pr-state:ready-to-merge', 'pr-state:not-approved'],
    workflowPrDetails: () => ({ ...target, head: options.moved && ++reads > 1 ? 'b'.repeat(40) : head }),
    workflowCi: () => options.gates ?? 'green',
    workflowReviewPolicy: () => ({ ...target, policy: options.hostPolicy ?? 'unprotected' }),
    workflowReviews: () => options.approvals ?? [],
    workflowReviewIdentity: () => 'reviewer-bot',
    readPermission: () => 'write',
    readLabels: () => [`risk:${options.tier ?? 'red'}`],
    readCheck: () => null,
    concludeCheck: ({ state }: { state: string }) => {
      status.push(state)
      return { published: true }
    },
    setPrState: ({ label }: { label: string }) => {
      labels.push(label)
      return { confirmed: true }
    },
  }
  const run = () => conclude({ pr: 42, sha: head, verdict: 'approved', repo: 'fixture/repo', repoRoot: options.root, host })
  return { run, labels, status }
}

describe('adopted review policy publication', () => {
  it('publishes ready only after green gates and trusted explicit waiver', () => {
    const t = publish(fixture())
    t.run()
    expect(t.status).toEqual(['success'])
    expect(t.labels).toEqual(['pr-state:ready-to-merge'])
  })

  it.each([
    { explicit: 'true' },
    { explicit: 'malformed' },
    { enforcement: 'enabled' },
  ])('retains strict defaults with unwaived policy %j', policy => {
    const t = publish(fixture(policy))
    t.run()
    expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
  })

  it.each(['protected', 'unknown'])('does not waive stronger or unknown host policy (%s)', hostPolicy => {
    const t = publish({ ...fixture(), hostPolicy })
    t.run()
    expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
  })

  it('does not announce ready when CI is missing', () => {
    const t = publish({ ...fixture(), gates: 'pending' })
    t.run()
    expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
  })

  it('does not publish against a moved PR head', () => {
    const t = publish({ ...fixture(), moved: true })
    expect(t.run).toThrow()
    expect(t.status).toEqual([])
    expect(t.labels).toEqual([])
  })

  it.each(['author', 'reviewer-bot', 'other'])('requires exact-head non-author independent approval (%s)', login => {
    const t = publish({
      ...fixture({ explicit: 'true' }),
      approvals: [{ login, state: 'APPROVED', head: login === 'other' ? 'b'.repeat(40) : head, human: true }],
    })
    t.run()
    expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
  })

  it('accepts current-head authorized non-author approval', () => {
    const t = publish({
      ...fixture({ explicit: 'true' }),
      approvals: [{ login: 'other', state: 'APPROVED', head, human: true }],
    })
    t.run()
    expect(t.labels).toEqual(['pr-state:ready-to-merge'])
  })
})
