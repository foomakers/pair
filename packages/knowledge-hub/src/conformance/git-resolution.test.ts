import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const helper = resolve('dataset/.skills/capability/resolve-conflicts/scripts/resolve.mjs')
const roots: string[] = []
const shared = 'shared file.txt'
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))

function fixture(paths = [shared], featureText = 'feature') {
  const worktree = mkdtempSync(join(tmpdir(), 'pair-resolve-'))
  roots.push(worktree)
  git(worktree, 'init', '-b', 'main')
  git(worktree, 'config', 'user.name', 'Test')
  git(worktree, 'config', 'user.email', 'test@example.test')
  function commit(text: string) {
    for (const path of paths) writeFileSync(join(worktree, path), text + '\n')
    git(worktree, 'add', '.')
    git(worktree, 'commit', '-m', text)
    return git(worktree, 'rev-parse', 'HEAD')
  }
  commit('original')
  git(worktree, 'checkout', '-b', 'feature')
  const expectedHead = commit(featureText)
  git(worktree, 'checkout', 'main')
  writeFileSync(join(worktree, 'base.txt'), 'automatic\n')
  const baseSha = commit('base')
  git(worktree, 'checkout', 'feature')
  const remote = join(worktree, '.git', 'remote.git')
  git(worktree, 'clone', '--bare', '.', remote)
  git(worktree, 'remote', 'add', 'origin', remote)
  const ref = 'refs/heads/feature'
  const baseRef = 'refs/heads/main'
  const request = { worktree, remote: 'origin', ref, expectedHead, baseRef, baseSha, paths }
  return { worktree, remote, request }
}

type Fixture = ReturnType<typeof fixture>

function run(f: Fixture, action: 'start' | 'publish', paths = f.request.paths) {
  const request = JSON.stringify({ ...f.request, paths, action })
  const result = spawnSync(process.execPath, [helper, request], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TRACE: join(f.worktree, '.git', 'trace') },
  })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

function start() {
  const f = fixture()
  expect(run(f, 'start')).toMatchObject({ status: 'conflict', paths: [shared] })
  expect(git(f.worktree, 'rev-parse', 'MERGE_HEAD')).toBe(f.request.baseSha)
  expect(git(f.worktree, 'diff', '--name-only', '--diff-filter=U')).toBe(shared)
  expect(git(f.remote, 'rev-parse', f.request.ref)).toBe(f.request.expectedHead)
  return f
}

function expectRestored(f: Fixture, head = f.request.expectedHead, base = f.request.baseSha) {
  expect(git(f.remote, 'rev-parse', f.request.ref)).toBe(head)
  expect(git(f.remote, 'rev-parse', f.request.baseRef)).toBe(base)
  expect(git(f.worktree, 'symbolic-ref', 'HEAD')).toBe(f.request.ref)
  expect(git(f.worktree, 'rev-parse', 'HEAD')).toBe(f.request.expectedHead)
  expect(git(f.worktree, 'status', '--porcelain')).toBe('')
  expect(existsSync(join(f.worktree, '.git', 'MERGE_HEAD'))).toBe(false)
}

// #924 AC3. Only installed mirrors are generated. Their source is editable.
describe('never-resolve paths', () => {
  // #924 R2 AC3/8 — lockfiles park the entire resolution at any depth.
  const locks = [
    'pnpm-lock.yaml',
    'web/package-lock.json',
    'web/yarn.lock',
    'gradle.lockfile',
    'app/gradle.lockfile',
    '.terraform.lock.hcl',
    'infra/prod/.terraform.lock.hcl',
    'go.work.sum',
    'services/go.work.sum',
    'conda-lock.yml',
    'ml/conda-lock.yml',
  ]
  const mirrors = [
    '.claude/skills/pair-next/SKILL.md',
    '.claude/agents/a.md',
    '.claude/workflows/helper.mjs',
    '.github/agents/a.md',
    '.pair/knowledge/a.md',
  ]
  const authored = [
    '.pair/adoption/tech/architecture.md',
    'packages/knowledge-hub/dataset/.skills/next/SKILL.md',
  ]
  it.each([
    ['lockfiles', locks, locks],
    ['mirrors', mirrors, mirrors],
    ['mixed', ['src/app.ts', 'pnpm-lock.yaml'], ['pnpm-lock.yaml']],
    ['authored', authored, []],
  ] as const)('filters %s', async (_kind, paths, expected) => {
    const { blockedPaths } = await import(helper)
    expect(blockedPaths([...paths])).toEqual(expected)
  })

  it('blocks the whole merge when any conflict is a lockfile', () => {
    const f = fixture([shared, 'pnpm-lock.yaml'])
    expect(run(f, 'start')).toMatchObject({
      status: 'blocked',
      paths: expect.arrayContaining(['pnpm-lock.yaml']),
    })
    expectRestored(f)
  })
})

describe('resolve-conflicts (#924 AC1, AC5)', () => {
  it('refuses staged Git markers at the configured width (#924 R3)', () => {
    const f = fixture(['short.txt'])
    writeFileSync(join(f.worktree, '.git/info/attributes'), 'short.txt conflict-marker-size=5\n')
    expect(run(f, 'start').status).toBe('conflict')
    expect(readFileSync(join(f.worktree, 'short.txt'), 'utf8')).toMatch(/^<<<<< HEAD$/m)
    git(f.worktree, 'add', 'short.txt')
    expect(run(f, 'publish')).toMatchObject({ status: 'error', reason: 'Conflict markers remain' })
    expectRestored(f)
  })

  it('allows a Markdown heading underlined with equals signs (#924 R3)', () => {
    const f = fixture(['guide.md'])
    expect(run(f, 'start').status).toBe('conflict')
    writeFileSync(join(f.worktree, 'guide.md'), 'Changes\n=======\n\nfeature and base\n')
    git(f.worktree, 'add', 'guide.md')
    expect(run(f, 'publish').status).toBe('updated')
  })

  // The diff3 separator follows the original text, not the text left above it.
  it.each(['merge', 'diff3'])('refuses a leftover Markdown separator (%s, #924 R8)', style => {
    const f = fixture(['guide.md'])
    git(f.worktree, 'config', 'merge.conflictStyle', style)
    expect(run(f, 'start').status).toBe('conflict')
    writeFileSync(join(f.worktree, 'guide.md'), 'feature\n=======\nbase\n')
    git(f.worktree, 'add', 'guide.md')
    expect(run(f, 'publish')).toMatchObject({ status: 'error', reason: 'Conflict markers remain' })
    expectRestored(f)
  })

  it('keeps a Markdown heading that a parent already has (#924 R8)', () => {
    const f = fixture(['guide.md'], 'feature\n=======')
    expect(run(f, 'start').status).toBe('conflict')
    writeFileSync(join(f.worktree, 'guide.md'), 'feature\n=======\n\nbase\n')
    git(f.worktree, 'add', 'guide.md')
    expect(run(f, 'publish').status).toBe('updated')
  })

  it('publishes the two-parent merge with a lease and preserves automatic base changes', () => {
    const f = start()
    const { ref, expectedHead: oldHead, baseSha } = f.request
    writeFileSync(join(f.worktree, shared), 'feature and base\n')
    git(f.worktree, 'add', '--', shared)
    const result = run(f, 'publish')
    const newHead = git(f.remote, 'rev-parse', ref)
    expect(result).toMatchObject({ status: 'updated', oldHead, newHead, baseSha, paths: [shared] })
    expect(git(f.remote, 'show', '-s', '--format=%P', newHead)).toBe(`${oldHead} ${baseSha}`)
    expect(git(f.remote, 'show', `${newHead}:${shared}`)).toBe('feature and base')
    expect(git(f.remote, 'show', `${newHead}:base.txt`)).toBe('automatic')
    expect(git(f.worktree, 'rev-parse', 'HEAD')).toBe(newHead)
    expect(git(f.worktree, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(f.worktree, '.git', 'trace'), 'utf8')).toContain(
      `--force-with-lease=${ref}:${oldHead}`,
    )
  })

  it('aborts when the reported list omits an actual conflict', () => {
    const f = fixture([shared, 'another.txt'])
    expect(run(f, 'start', [shared]).status).toBe('error')
    expectRestored(f)
  })

  it.each(['staged markers', 'extra file', 'changed automatic merge', 'expanded path list'])(
    'refuses %s and restores the starting branch',
    problem => {
      const f = start()
      if (problem !== 'staged markers') writeFileSync(join(f.worktree, shared), 'resolved\n')
      if (problem === 'extra file') writeFileSync(join(f.worktree, 'extra.txt'), 'extra\n')
      if (problem === 'changed automatic merge' || problem === 'expanded path list') {
        writeFileSync(join(f.worktree, 'base.txt'), 'overwritten\n')
      }
      git(f.worktree, 'add', '.')
      const paths = problem === 'expanded path list' ? [shared, 'base.txt'] : [shared]
      expect(run(f, 'publish', paths).status).toBe('error')
      expectRestored(f)
    },
  )

  describe.each(['path', 'URL'])('a remote addressed by %s (#924 R4 AC1/5)', address => {
    function resolvedMerge() {
      const f = fixture()
      if (address === 'URL') git(f.worktree, 'remote', 'set-url', 'origin', `file://${f.remote}`)
      expect(run(f, 'start').status).toBe('conflict')
      writeFileSync(join(f.worktree, shared), 'resolved\n')
      git(f.worktree, 'add', '--', shared)
      return f
    }

    it('publishes while the base is unchanged', () => {
      const f = resolvedMerge()
      const result = run(f, 'publish')
      expect(result.status).toBe('updated')
      expect(git(f.remote, 'rev-parse', f.request.ref)).toBe(result.newHead)
    })

    it('withdraws the head and restores when the base moves during the push', () => {
      const f = resolvedMerge()
      const { baseRef, baseSha, expectedHead } = f.request
      // A competing writer moves the base after the last check, while the pre-push hook runs.
      writeFileSync(
        join(f.worktree, '.git/hooks/pre-push'),
        `#!/bin/sh\ngit --git-dir='${f.remote}' update-ref ${baseRef} ${expectedHead} ${baseSha}\n`,
        { mode: 0o755 },
      )
      expect(run(f, 'publish')).toMatchObject({
        status: 'error',
        reason: expect.stringMatching(/base changed/i),
      })
      expectRestored(f, expectedHead, expectedHead)
    })
  })

  it.each(['head', 'base', 'rejected push'])(
    'restores after a remote change or rejection (%s)',
    problem => {
      const f = start()
      const { ref, baseRef, expectedHead, baseSha } = f.request
      writeFileSync(join(f.worktree, shared), 'resolved\n')
      git(f.worktree, 'add', '--', shared)
      if (problem === 'head') git(f.remote, 'update-ref', ref, baseSha)
      if (problem === 'base') git(f.remote, 'update-ref', baseRef, expectedHead)
      if (problem === 'rejected push') {
        writeFileSync(join(f.remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', {
          mode: 0o755,
        })
      }
      expect(run(f, 'publish').status).toBe('error')
      expectRestored(
        f,
        problem === 'head' ? baseSha : expectedHead,
        problem === 'base' ? expectedHead : baseSha,
      )
    },
  )
})
