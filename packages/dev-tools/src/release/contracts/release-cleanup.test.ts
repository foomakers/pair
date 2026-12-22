import { spawnSync } from 'child_process'
import { fileSystemService as fs } from '@pair/content-ops'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REPO_ROOT } from '../../quality-gates/repo-root'

// #873: the cleanup job was green while deleting nothing. The workflow's own script runs here
// against stubbed git/gh/pnpm.
type Step = { run?: string }
const steps: Step[] = parse(
  String(fs.readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'))),
).jobs.cleanup.steps
const isCleanup = (s: Step) => !!s.run?.includes('--cleanup-for')

let dir = ''
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const PREDECESSORS = '["v0.6.0-pre.1","v0.6.0-pre.2"]'

function cleanup(env: { LIST?: string; FAIL_CALL?: string; FAIL_MSG?: string } = {}) {
  dir = fs.mkdtempSync(join(tmpdir(), 'cleanup-'))
  const stub = (name: string, body: string) => {
    fs.writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
    fs.chmodSync(join(dir, name), 0o755)
  }
  stub('git', 'exit 0')
  stub('pnpm', '[ -n "$LIST" ] || { echo "Cannot find module" >&2; exit 1; }\necho "$LIST"')
  stub(
    'gh',
    `echo "$*" >> "${dir}/gh.log"
if [ -n "$FAIL_CALL" ]; then case "$*" in *"$FAIL_CALL"*) echo "$FAIL_MSG" >&2; exit 1;; esac; fi
case "$*" in *--paginate*) echo 42;; esac`,
  )
  fs.writeFileSync(join(dir, 'step.sh'), steps.find(isCleanup)?.run as string)
  const result = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      TAG: 'v0.6.0-pre.3',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_REPOSITORY_OWNER: 'o',
      LIST: PREDECESSORS,
      ...env,
    },
  })
  const log = join(dir, 'gh.log')
  const calls = fs.existsSync(log) ? String(fs.readFileSync(log)).trim().split('\n') : []
  const deletions = calls.filter(c => /release delete|-X DELETE/.test(c))
  return { status: result.status, output: result.stdout + result.stderr, deletions }
}

const deletionsOf = (t: string) => [
  `release delete ${t} --yes`,
  'api -X DELETE /orgs/o/packages/npm/pair-cli/versions/42',
  `api -X DELETE repos/o/r/git/refs/tags/${t}`,
]

describe('release cleanup job (#873)', () => {
  it('builds content-ops before computing the list', () => {
    const build = steps.findIndex(s => s.run === 'pnpm --filter @pair/content-ops build')
    expect(build).toBeGreaterThanOrEqual(0)
    expect(build).toBeLessThan(steps.findIndex(isCleanup))
  })

  it('deletes release, package version, then tag of every predecessor', () => {
    const { status, deletions } = cleanup()
    expect(status).toBe(0)
    expect(deletions).toEqual([...deletionsOf('v0.6.0-pre.1'), ...deletionsOf('v0.6.0-pre.2')])
  })

  it('is green and deletes nothing without predecessors', () => {
    const { status, deletions } = cleanup({ LIST: '[]' })
    expect(status).toBe(0)
    expect(deletions).toEqual([])
  })

  it('fails and deletes nothing when the list cannot be computed', () => {
    const { status, deletions } = cleanup({ LIST: '' })
    expect(status).not.toBe(0)
    expect(deletions).toEqual([])
  })

  it.each(['release delete', '--paginate', 'versions/42', 'git/refs/tags'])(
    'fails naming the predecessor and keeps its tag when "%s" errors',
    FAIL_CALL => {
      const { status, output, deletions } = cleanup({ FAIL_CALL, FAIL_MSG: 'gh: HTTP 500' })
      expect(status).not.toBe(0)
      expect(output).toMatch(/::error::.*v0\.6\.0-pre\.1/)
      expect(deletions.join()).not.toContain('pre.2')
      if (FAIL_CALL !== 'git/refs/tags') expect(deletions.join()).not.toContain('git/refs/tags')
    },
  )

  // messages as printed by gh 2.108
  it.each([
    ['release delete', 'release not found'],
    ['--paginate', 'gh: Package not found. (HTTP 404)'],
    ['versions/42', 'gh: Package version not found. (HTTP 404)'],
    ['git/refs/tags', 'gh: Reference does not exist (HTTP 422)'],
  ])('skips an already absent target: %s', (FAIL_CALL, FAIL_MSG) => {
    const { status, deletions } = cleanup({ FAIL_CALL, FAIL_MSG })
    expect(status).toBe(0)
    expect(deletions.join()).toContain('git/refs/tags/v0.6.0-pre.2')
  })
})
