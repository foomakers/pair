import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const publisherPath = '../../dataset/.skills/capability/workflow/scripts/pr-state.mjs'
const { conclude, synthesize } = await import(publisherPath)
const head = 'a'.repeat(40)
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture({ explicit = 'false', enforcement = 'disabled' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pair-approval-policy-'))
  roots.push(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Pair fixture')
  git('config', 'user.email', 'pair-fixture@example.invalid')
  mkdirSync(join(root, '.pair/adoption/tech'), { recursive: true })
  writeFileSync(
    join(root, '.pair/adoption/tech/way-of-working.md'),
    '- **Review enforcement**: `' + enforcement + '` fixture\n',
  )
  writeFileSync(
    join(root, '.pair/adoption/tech/risk-matrix.md'),
    '## Overrides\n- tier.red.explicit-approval: ' + explicit + '\n',
  )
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
  gateSignal?: string
  wrongPr?: boolean
  token?: { valid: boolean; edited?: boolean; app?: boolean }
  approvals?: { login: string; state: string; head: string; human: boolean }[]
  tier?: string
}) {
  const labels: string[] = []
  const status: string[] = []
  let reads = 0
  const target = {
    pr: options.wrongPr ? 43 : 42,
    head,
    base: 'main',
    baseSha: options.base,
    author: 'author',
  }
  const host = {
    checkContext: 'pair-review',
    stateLabels: ['pr-state:to-be-reviewed', 'pr-state:ready-to-merge', 'pr-state:not-approved'],
    workflowPrDetails: () => ({
      ...target,
      head: options.moved && ++reads > 1 ? 'b'.repeat(40) : head,
    }),
    workflowCi: () => options.gates ?? 'green',
    workflowReviewPolicy: () => ({ ...target, policy: options.hostPolicy ?? 'unprotected' }),
    workflowReviews: () => options.approvals ?? [],
    workflowReviewIdentity: () => 'reviewer-bot',
    readPermission: () => 'write',
    listComments: () =>
      options.token
        ? [
            {
              authorLogin: 'author',
              authorIsUser: true,
              performedViaApp: options.token.app ?? false,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: options.token.edited ? '2026-01-02T00:00:00Z' : '2026-01-01T00:00:00Z',
            },
          ]
        : [],
    workflowApprovalToken: () => options.token?.valid === true,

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
  const run = () =>
    conclude({
      pr: 42,
      sha: head,
      verdict: 'approved',
      repo: 'fixture/repo',
      repoRoot: options.root,
      host,
    })
  const inspect = () =>
    synthesize({
      pr: 42,
      sha: head,
      verdict: 'approved',
      repo: 'fixture/repo',
      repoRoot: options.root,
      host,
      gateSignal: options.gateSignal,
    })
  return { run, inspect, labels, status }
}

describe('adopted review policy publication', () => {
  it('publishes ready only after green gates and trusted explicit waiver', () => {
    const t = publish(fixture())
    t.run()
    expect(t.status).toEqual(['success'])
    expect(t.labels).toEqual(['pr-state:ready-to-merge'])
  })

  it.each([{ explicit: 'true' }, { explicit: 'malformed' }, { enforcement: 'enabled' }])(
    'retains strict defaults with unwaived policy %j',
    policy => {
      const t = publish(fixture(policy))
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    },
  )

  it.each(['protected', 'unknown'])(
    'does not waive stronger or unknown host policy (%s)',
    hostPolicy => {
      const t = publish({ ...fixture(), hostPolicy })
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    },
  )

  it('does not announce ready when CI is missing', () => {
    const t = publish({ ...fixture(), gates: 'pending' })
    t.run()
    expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
  })

  it('never ignores a failing local review gate even with green host CI', () => {
    const t = publish({ ...fixture(), gateSignal: 'fail' })
    expect(t.inspect().label).toBe('pr-state:to-be-reviewed')
  })

  it('does not publish against a different PR identity', () => {
    const t = publish({ ...fixture(), wrongPr: true })
    expect(t.run).toThrow()
    expect(t.status).toEqual([])
    expect(t.labels).toEqual([])
  })

  it('does not publish against a moved PR head', () => {
    const t = publish({ ...fixture(), moved: true })
    expect(t.run).toThrow()
    expect(t.status).toEqual([])
    expect(t.labels).toEqual([])
  })

  it.each(['author', 'reviewer-bot', 'other'])(
    'requires exact-head non-author independent approval (%s)',
    login => {
      const t = publish({
        ...fixture({ explicit: 'true' }),
        approvals: [
          {
            login,
            state: 'APPROVED',
            head: login === 'other' ? 'b'.repeat(40) : head,
            human: true,
          },
        ],
      })
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    },
  )

  it.each([{ valid: false }, { valid: true, edited: true }, { valid: true, app: true }])(
    'rejects unverifiable solo token %j',
    token => {
      const t = publish({ ...fixture({ explicit: 'true' }), token })
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    },
  )

  it('retains the distinct platform-verified human solo token path', () => {
    const t = publish({ ...fixture({ explicit: 'true' }), token: { valid: true } })
    t.run()
    expect(t.labels).toEqual(['pr-state:ready-to-merge'])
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

const githubPath = '../../dataset/.skills/capability/workflow/scripts/host/github.mjs'
const githubAdapter = (await import(githubPath)).default
const baseSha = 'c'.repeat(40)

function hostFixture(mode: string) {
  const root = mkdtempSync(join(tmpdir(), 'pair-approval-host-'))
  roots.push(root)
  const bin = join(root, 'gh')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs')
const args = process.argv.slice(2).join(' ')
const mode = ${JSON.stringify(mode)}
if (args.includes('/pulls/42')) {
  const count = ${JSON.stringify(join(root, 'pull-count'))}
  const n = fs.existsSync(count) ? Number(fs.readFileSync(count, 'utf8')) : 0
  fs.writeFileSync(count, String(n + 1))
  console.log(JSON.stringify({number:42,head:{sha:n && mode === 'moved' ? '${'b'.repeat(40)}' : '${head}'},base:{ref:'main',sha:'${baseSha}'}}))
} else if (args.includes('/rules/branches/main')) {
  console.log(JSON.stringify(mode === 'rules' ? [{type:'pull_request'}] : []))
} else if (args.includes('/branches/main/protection')) {
  if (mode === 'classic') console.log('{}')
  else { console.error(mode === 'unknown' ? 'gh: Not Found (HTTP 404)' : 'gh: Branch not protected (HTTP 404)'); process.exit(1) }
} else if (args.includes('/branches/main')) {
  console.log(JSON.stringify({commit:{sha:'${baseSha}'},protected:mode === 'branch'}))
} else { console.error('unexpected '+args); process.exit(1) }
`,
    { mode: 0o700 },
  )
  return githubAdapter.instantiate({ ghBin: bin })
}

describe('GitHub review waiver host facts', () => {
  it('confirms all independent host protection reads on the exact head and base', () => {
    const host = hostFixture('clear')
    expect(host.workflowReviewPolicy({ pr: 42, expectedHead: head, repo: 'fixture/repo' })).toEqual(
      { pr: 42, head, base: 'main', baseSha, policy: 'unprotected' },
    )
  })

  it.each(['rules', 'classic', 'branch', 'unknown'])('does not grant a waiver for %s', mode => {
    const host = hostFixture(mode)
    expect(
      host.workflowReviewPolicy({ pr: 42, expectedHead: head, repo: 'fixture/repo' }).policy,
    ).not.toBe('unprotected')
  })

  it('rejects a head changed during readback', () => {
    const host = hostFixture('moved')
    expect(() =>
      host.workflowReviewPolicy({ pr: 42, expectedHead: head, repo: 'fixture/repo' }),
    ).toThrow(/moved/)
  })
})
