import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// AC2 (#752): the GitHub producer must establish an effective policy for the
// observed head and base before it can authorize alignment.
const adapterPath = '../../dataset/.skills/capability/workflow/scripts/host/github.mjs'
const githubAdapter = (await import(adapterPath)).default
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const other = 'c'.repeat(40)
const dirs: string[] = []

async function decision(options: {
  state?: string
  behind?: number
  strict?: boolean
  policyError?: boolean
  missingBase?: boolean
  movedHead?: boolean
  movedBase?: boolean
  staleSnapshot?: boolean
  targetMoves?: boolean
  classicError?: string
}) {
  const dir = mkdtempSync(join(tmpdir(), 'pair-base-update-'))
  dirs.push(dir)
  const fixture = join(dir, 'fixture.json')
  const count = join(dir, 'count')
  const bin = join(dir, 'gh')
  const branchCount = join(dir, 'branch-count')
  writeFileSync(fixture, JSON.stringify(options))
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('fs');
const o = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)}));
const args = process.argv.slice(2).join(' ');
let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(count)}, 'utf8')); } catch {}
if (/pulls\\/42(?:\\s|$)/.test(args)) {
  fs.writeFileSync(${JSON.stringify(count)}, String(++n));
  console.log(JSON.stringify({number:42, head:{sha:o.movedHead && n > 1 ? '${other}' : '${head}'}, base:o.missingBase ? {} : {ref:'main',sha:o.movedBase && n > 1 ? '${other}' : '${base}'}, mergeable_state:o.state ?? 'clean'}));
} else if (/branches\\/main(?:\\s|$)/.test(args)) {
  let b = 0; try { b = Number(fs.readFileSync(${JSON.stringify(branchCount)}, 'utf8')); } catch {}
  fs.writeFileSync(${JSON.stringify(branchCount)}, String(++b));
  console.log(JSON.stringify({name:'main', commit:{sha:o.targetMoves && b > 1 ? '${other}' : o.staleSnapshot ? '${other}' : '${base}'}}));
} else if (/compare\\//.test(args)) {
  const compared = args.includes('${other}...') ? '${other}' : '${base}';
  const behind = o.staleSnapshot ? Number(compared === '${other}') : o.behind ?? 0;
  console.log(JSON.stringify({behind_by:behind, status:behind ? 'behind' : 'identical', base_commit:{sha:compared}}));
} else if (/rules\\/branches|branches\\/.*\\/protection/.test(args)) {
  if (o.policyError) { console.error('HTTP 403: policy unavailable'); process.exit(1); }
  if (/protection/.test(args) && o.classicError) { console.error(o.classicError); process.exit(1); }
  if (/rules\\/branches/.test(args)) console.log(JSON.stringify(o.strict ? [{type:'required_status_checks',parameters:{strict_required_status_checks_policy:true,required_status_checks:[]}}] : []));
  else console.log(JSON.stringify({strict:!!o.strict, contexts:[]}));
} else { console.error('unexpected gh command: ' + args); process.exit(1); }
`,
  )
  chmodSync(bin, 0o755)
  const adapter = githubAdapter.instantiate({ ghBin: bin })
  return adapter.workflowBaseUpdate({ pr: 42, repo: 'owner/repo', expectedHead: head })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('GitHub base-update policy (#752 AC2)', () => {
  it('does not infer a requirement from behind without strict policy', async () => {
    await expect(decision({ state: 'behind', behind: 2 })).resolves.toBe('current')
  })
  it.each(['clean', 'unstable'])('accepts a current base with %s mergeability', async state => {
    await expect(decision({ state, strict: true })).resolves.toBe('current')
  })
  it('requires alignment when an enforced strict policy meets a stale head', async () => {
    await expect(decision({ state: 'behind', behind: 2, strict: true })).resolves.toBe('required')
  })
  it.each([
    ['policy unavailable', { policyError: true }],
    ['base identity unavailable', { missingBase: true }],
    [
      'base moved during observation',
      { state: 'behind', behind: 2, strict: true, movedBase: true },
    ],
  ])('refuses an unreadable or unpinned fact: %s', async (_name, options) => {
    await expect(decision(options)).rejects.toThrow()
  })
  it.each([
    [false, 'current'],
    [true, 'required'],
  ])(
    'uses effective rules when classic required checks are absent (strict: %s)',
    async (strict, expected) => {
      await expect(
        decision({
          behind: 2,
          strict,
          classicError: 'HTTP 404: Required status checks not enabled',
        }),
      ).resolves.toBe(expected)
    },
  )
  it.each(['HTTP 404: Not Found', 'HTTP 403: Forbidden'])(
    'refuses an opaque classic protection error: %s',
    async classicError => {
      await expect(decision({ classicError })).rejects.toThrow()
    },
  )
  it('uses the target branch when the PR base snapshot is stale', async () => {
    await expect(decision({ strict: true, staleSnapshot: true })).resolves.toBe('required')
  })
  it('refuses a target branch that moves during observation', async () => {
    await expect(decision({ strict: true, targetMoves: true })).rejects.toThrow()
  })
  it('refuses a head that moves during the policy observation', async () => {
    await expect(
      decision({ state: 'behind', behind: 2, strict: true, movedHead: true }),
    ).resolves.toEqual({ headChanged: true })
  })
})

// #953: reuse the executable GitHub host fixture to verify protection reads.
const baseSha = 'c'.repeat(40)

function hostFixture(mode: string) {
  const root = mkdtempSync(join(tmpdir(), 'pair-approval-host-'))
  dirs.push(root)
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
