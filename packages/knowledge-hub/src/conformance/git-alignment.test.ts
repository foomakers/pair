import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// AC3–AC4: the helper takes a JSON request and emits one JSON result.
const helper = resolve('dataset/.skills/capability/align-pr/scripts/align.mjs')
const roots: string[] = []
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function fixture(conflict = false, deletedSecret = false) {
  const root = mkdtempSync(join(tmpdir(), 'pair-align-'))
  roots.push(root)
  git(root, 'init', '--bare', 'remote.git')
  git(root, 'clone', 'remote.git', 'work')
  const work = join(root, 'work')
  const remote = join(root, 'remote.git')
  git(work, 'config', 'user.email', 'test@example.test')
  git(work, 'config', 'user.name', 'Test')
  writeFileSync(join(work, 'shared.txt'), 'original\n')
  if (deletedSecret) writeFileSync(join(work, 'secret'), 'tracked\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'initial')
  git(work, 'branch', '-M', 'main')
  git(work, 'push', 'origin', 'main')
  git(work, 'checkout', '-b', 'feature')
  writeFileSync(join(work, conflict ? 'shared.txt' : 'feature.txt'), 'feature\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'feature')
  git(work, 'push', 'origin', 'feature')
  const head = git(work, 'rev-parse', 'HEAD')
  git(work, 'checkout', 'main')
  writeFileSync(join(work, conflict ? 'shared.txt' : 'base.txt'), 'base\n')
  if (deletedSecret) rmSync(join(work, 'secret'))
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'base')
  git(work, 'push', 'origin', 'main')
  const base = git(work, 'rev-parse', 'HEAD')
  git(work, 'checkout', 'feature')
  return { work, remote, head, base }
}

function align(
  f: ReturnType<typeof fixture>,
  overrides: Record<string, string> = {},
  env: NodeJS.ProcessEnv = process.env,
) {
  const request = {
    worktree: f.work,
    remote: 'origin',
    ref: 'refs/heads/feature',
    expectedHead: f.head,
    baseRef: 'refs/heads/main',
    baseSha: f.base,
    ...overrides,
  }
  const run = spawnSync('node', [helper, JSON.stringify(request)], { encoding: 'utf8', env })
  expect(run.status, run.stderr).toBe(0)
  return JSON.parse(run.stdout)
}

const remoteHead = (f: ReturnType<typeof fixture>) =>
  git(f.remote, 'rev-parse', 'refs/heads/feature')
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))

describe('alignment skill distribution (#752)', () => {
  const skill = readFileSync(resolve('dataset/.skills/capability/align-pr/SKILL.md'), 'utf8')

  it('declares the dataset short name', () => {
    expect(skill).toMatch(/^name:[ \t]*align-pr[ \t]*$/m)
  })

  it('instructs a routeable workflow envelope', () => {
    expect(skill).toMatch(/fenced\s+`?json`?/i)
    expect(skill).toMatch(/summary/i)
    expect(skill).toMatch(/result/i)
    expect(skill).toMatch(/status.*ok/i)
    expect(skill).toMatch(/status.*failed/i)
  })
})

describe('Git alignment (AC3–AC4)', () => {
  // #752 AC3: matching object IDs in another repository do not authorize publication there.
  it('refuses a different push URL even when both repositories have matching refs', () => {
    const f = fixture()
    const other = join(f.work, '..', 'other.git')
    git(f.work, 'clone', '--bare', f.remote, other)
    git(f.work, 'remote', 'set-url', '--push', 'origin', other)
    const result = align(f)
    expect(remoteHead(f)).toBe(f.head)
    expect(git(other, 'rev-parse', 'refs/heads/feature')).toBe(f.head)
    expect(result.status).toBe('error')
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  it('accepts an explicit push URL naming the same repository', () => {
    const f = fixture()
    git(f.work, 'remote', 'set-url', '--push', 'origin', f.remote)
    expect(align(f).status).toBe('updated')
    expect(remoteHead(f)).toBe(git(f.work, 'rev-parse', 'HEAD'))
  })

  // #752 AC3: equivalent HTTPS fetch and SSH push identities use the verified push transport.
  it('publishes to the verified SSH push URL with a lease when fetch uses HTTPS', () => {
    const f = fixture()
    const bin = join(f.work, '.git', 'test-bin')
    mkdirSync(bin)
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const log = join(bin, 'push')
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
if [ "$1" = remote ] && [ "$2" = get-url ]; then
  case "$3" in --push) printf '%s\\n' 'git@github.com:owner/repo.git';; *) printf '%s\\n' 'https://github.com/owner/repo.git';; esac
  exit 0
fi
if [ "$1" = push ]; then
  printf '%s\\n' "$2" "$4" "$5" > '${log}'
  [ "$4" = 'git@github.com:owner/repo.git' ] || exit 1
  exec '${realGit}' push "$2" -- '${f.remote}' "$5"
fi
exec '${realGit}' "$@"
`,
      { mode: 0o755 },
    )
    const result = align(
      f,
      { repository: 'owner/repo' },
      { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    )
    expect(result.status).toBe('updated')
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      `--force-with-lease=refs/heads/feature:${f.head}`,
      'git@github.com:owner/repo.git',
      `${result.newHead}:refs/heads/feature`,
    ])
    expect(remoteHead(f)).toBe(result.newHead)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  it('publishes a clean aligned head and reports both heads and base', () => {
    const f = fixture()
    const result = align(f)
    expect(result.status).toBe('updated')
    expect(result.oldHead).toBe(f.head)
    expect(result.baseSha).toBe(f.base)
    expect(result.newHead).not.toBe(f.head)
    expect(remoteHead(f)).toBe(result.newHead)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(result.newHead)
    expect(git(f.work, 'merge-base', '--is-ancestor', f.base, 'HEAD')).toBe('')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
    expect(readFileSync(join(f.work, 'base.txt'), 'utf8')).toBe('base\n')
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  it('reports unchanged when the base is already an ancestor', () => {
    const f = fixture()
    const result = align(f, { baseRef: 'refs/heads/feature', baseSha: f.head })
    expect(result.status).toBe('unchanged')
    expect(result.head).toBe(f.head)
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  // #752 F10: a resolved pending merge is still an active operation.
  it('preserves a pending merge even when its index is clean', () => {
    const f = fixture(true)
    spawnSync('git', ['merge', f.base], { cwd: f.work })
    writeFileSync(join(f.work, 'shared.txt'), 'feature\n')
    git(f.work, 'add', 'shared.txt')
    expect(git(f.work, 'status', '--porcelain')).toBe('')
    expect(align(f).status).toBe('error')
    expect(git(f.work, 'rev-parse', 'MERGE_HEAD')).toBe(f.base)
    expect(remoteHead(f)).toBe(f.head)
  })

  it('rejects a dirty worktree without changing files or refs', () => {
    const f = fixture()
    writeFileSync(join(f.work, 'feature.txt'), 'local work\n')
    expect(align(f).status).toBe('error')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('local work\n')
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(remoteHead(f)).toBe(f.head)
  })

  // #752 AC3: ignored local work must survive alignment and rollback.
  it.each(['merge', 'rejected push'])('preserves an ignored file during %s', path => {
    const f = fixture()
    git(f.work, 'checkout', 'main')
    writeFileSync(join(f.work, 'secret'), 'base\n')
    git(f.work, 'add', 'secret')
    git(f.work, 'commit', '-m', 'add base file')
    git(f.work, 'push', 'origin', 'main')
    f.base = git(f.work, 'rev-parse', 'HEAD')
    git(f.work, 'checkout', 'feature')
    writeFileSync(join(f.work, '.git', 'info', 'exclude'), 'secret\n')
    writeFileSync(join(f.work, 'secret'), 'local\n')
    if (path === 'rejected push') {
      writeFileSync(join(f.work, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      })
    }
    expect(git(f.work, 'status', '--porcelain')).toBe('')
    const result = align(f)
    expect(readFileSync(join(f.work, 'secret'), 'utf8')).toBe('local\n')
    expect(result.status).toBe('error')
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.remote, 'rev-parse', 'refs/heads/main')).toBe(f.base)
  })

  it('rejects a divergent local head without changing refs or content', () => {
    const f = fixture()
    writeFileSync(join(f.work, 'local.txt'), 'local commit\n')
    git(f.work, 'add', '.')
    git(f.work, 'commit', '-m', 'local')
    const local = git(f.work, 'rev-parse', 'HEAD')
    expect(align(f).status).toBe('error')
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(local)
    expect(remoteHead(f)).toBe(f.head)
    expect(readFileSync(join(f.work, 'local.txt'), 'utf8')).toBe('local commit\n')
  })

  it('rejects a remote move during push and preserves the competing head', () => {
    const f = fixture()
    const hook = join(f.work, '.git/hooks/pre-push')
    writeFileSync(
      hook,
      `#!/bin/sh\ngit --git-dir='${f.remote}' update-ref refs/heads/feature ${f.base} ${f.head}\n`,
      { mode: 0o755 },
    )
    expect(align(f).status).toBe('error')
    expect(remoteHead(f)).toBe(f.base)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'symbolic-ref', 'HEAD')).toBe('refs/heads/feature')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  // #752 AC3: failed rollback transitions must preserve work and explain recovery.
  it.each(['checkout', 'update-ref', 'symbolic-ref'])(
    'reports a recoverable rollback after %s fails',
    transition => {
      const f = fixture()
      const bin = join(f.work, '.git', 'test-bin')
      mkdirSync(bin)
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
      writeFileSync(join(f.work, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      })
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh
if [ "$1" = '${transition}' ]; then
  if [ "$1" = checkout ] && [ "$2" != --detach ]; then exec '${realGit}' "$@"; fi
  if [ "$1" = symbolic-ref ] && [ "$2" != HEAD ]; then exec '${realGit}' "$@"; fi
  if [ "$1" = update-ref ]; then '${realGit}' update-ref refs/heads/feature ${f.base}; fi
  echo 'injected rollback failure' >&2
  exit 1
fi
exec '${realGit}' "$@"
`,
        { mode: 0o755 },
      )
      const result = align(f, {}, { ...process.env, PATH: `${bin}:${process.env.PATH}` })
      expect(result.status).toBe('error')
      expect(remoteHead(f)).toBe(f.head)
      expect(git(f.remote, 'rev-parse', 'refs/heads/main')).toBe(f.base)
      expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
      expect(git(f.work, 'status', '--porcelain')).toBe('')
      const branch = git(f.work, 'rev-parse', 'refs/heads/feature')
      if (transition === 'update-ref') expect(branch).toBe(f.base)
      else if (transition === 'symbolic-ref') expect(branch).toBe(f.head)
      else expect(git(f.work, 'merge-base', '--is-ancestor', f.head, branch)).toBe('')
      // An incomplete rollback must identify its state and how to recover it.
      expect(JSON.stringify(result)).toMatch(/recover/i)
      expect(JSON.stringify(result)).toContain('refs/heads/feature')
      expect(JSON.stringify(result)).toContain(git(f.work, 'rev-parse', 'HEAD'))
      if (transition !== 'checkout') expect(JSON.stringify(result)).toMatch(/detached/i)
    },
  )

  // #752 AC3: rollback must preserve ignored work created after the merge.
  it('preserves ignored work created during a rejected push', () => {
    const f = fixture(false, true)
    writeFileSync(join(f.work, '.git', 'info', 'exclude'), 'secret\n')
    writeFileSync(
      join(f.work, '.git', 'hooks', 'pre-push'),
      `#!/bin/sh
printf 'local\\n' > secret
git --git-dir='${f.remote}' update-ref refs/heads/feature ${f.base} ${f.head}
`,
      { mode: 0o755 },
    )
    expect(align(f).status).toBe('error')
    expect(readFileSync(join(f.work, 'secret'), 'utf8')).toBe('local\n')
    expect(remoteHead(f)).toBe(f.base)
    expect(git(f.remote, 'rev-parse', 'refs/heads/main')).toBe(f.base)
    expect(git(f.work, 'merge-base', '--is-ancestor', f.head, 'HEAD')).toBe('')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  it('reports an error when conflict abort fails and leaves unmerged paths', () => {
    const f = fixture(true)
    const bin = join(f.work, '.git', 'test-bin')
    mkdirSync(bin)
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
if [ "$1" = merge ] && [ "$2" = --abort ]; then exit 1; fi
exec '${realGit}' "$@"
`,
      { mode: 0o755 },
    )
    const result = align(f, {}, { ...process.env, PATH: `${bin}:${process.env.PATH}` })
    expect(result.status).toBe('error')
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'diff', '--name-only', '--diff-filter=U')).toBe('shared.txt')
  })

  it.each(['head', 'base'])(
    'rejects a remote %s mismatch without changing worktree or PR ref',
    which => {
      const f = fixture()
      const overrides = which === 'head' ? { expectedHead: f.base } : { baseSha: f.head }
      expect(align(f, overrides).status).toBe('error')
      expect(remoteHead(f)).toBe(f.head)
      expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
      expect(git(f.work, 'status', '--porcelain')).toBe('')
      expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
    },
  )

  it('reports conflict paths and restores the starting worktree', () => {
    const f = fixture(true)
    const result = align(f)
    expect(result.status).toBe('conflict')
    expect(result.paths).toContain('shared.txt')
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(readFileSync(join(f.work, 'shared.txt'), 'utf8')).toBe('feature\n')
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })
})

// #752 AC3: invalid transport/ref values must be rejected before invoking Git.
describe('alignment input boundaries', () => {
  it('documents an invocation that safely passes a quoted request without shell execution', () => {
    const skill = readFileSync(resolve('dataset/.skills/capability/align-pr/SKILL.md'), 'utf8')
    const example = skill.match(/`(node <skill-dir>\/scripts\/align\.mjs [^`]+)`/)?.[1]
    expect(example).toBeDefined()
    const request = JSON.stringify({
      worktree: "/tmp/O'Brien; $(touch /tmp/unsafe)",
      remote: 'origin',
    })
    const command = example!.replace('<skill-dir>', '/tmp/skill').replace('<JSON request>', request)
    // Parse only: never execute request text as shell code.
    const parsed = spawnSync('sh', ['-n'], { input: command, encoding: 'utf8' })
    expect(parsed.status, parsed.stderr).toBe(0)
  })
  it.each([
    ['remote helper', { remote: 'ext::sh -c dangerous' }],
    ['invalid ref', { ref: 'refs/heads/bad..name' }],
    ['invalid base ref', { baseRef: 'refs/heads/bad.lock' }],
  ])('rejects %s before any Git command', (_label, input) => {
    const f = fixture()
    const bin = join(f.work, '.git', 'test-bin')
    mkdirSync(bin)
    const log = join(bin, 'calls')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf called >> '${log}'\nexit 1\n`, {
      mode: 0o755,
    })
    expect(align(f, input, { ...process.env, PATH: `${bin}:${process.env.PATH}` }).status).toBe(
      'error',
    )
    expect(() => readFileSync(log)).toThrow()
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
  })

  it('rejects a remote-only PR head move while local HEAD still matches', () => {
    const f = fixture()
    git(f.remote, 'update-ref', 'refs/heads/feature', f.base, f.head)
    expect(align(f).status).toBe('error')
    expect(remoteHead(f)).toBe(f.base)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
  })

  it('rejects a base move between observation and fetch', () => {
    const f = fixture()
    const bin = join(f.work, '.git', 'test-bin')
    mkdirSync(bin)
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
if [ "$1" = fetch ]; then '${realGit}' --git-dir='${f.remote}' update-ref refs/heads/main ${f.head} ${f.base}; fi
exec '${realGit}' "$@"
`,
      { mode: 0o755 },
    )
    expect(align(f, {}, { ...process.env, PATH: `${bin}:${process.env.PATH}` }).status).toBe(
      'error',
    )
    expect(git(f.remote, 'rev-parse', 'refs/heads/main')).toBe(f.head)
    expect(remoteHead(f)).toBe(f.head)
    expect(git(f.work, 'rev-parse', 'HEAD')).toBe(f.head)
    expect(git(f.work, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(f.work, 'feature.txt'), 'utf8')).toBe('feature\n')
  })

  it('accepts a local path remote', () => {
    const f = fixture()
    expect(align(f, { remote: f.remote }).status).toBe('updated')
    expect(remoteHead(f)).toBe(git(f.work, 'rev-parse', 'HEAD'))
  })
})

// #629: spawnSync kills a git child whose output passes its maxBuffer (1 MiB by default).
describe('git spawn limits (#629)', () => {
  it('aligns a worktree whose ignored-file listing exceeds 1 MiB', () => {
    const f = fixture()
    appendFileSync(join(f.work, '.git/info/exclude'), 'ignored/\n')
    const dir = join(f.work, 'ignored', ...Array.from({ length: 3 }, () => 'd'.repeat(200)))
    mkdirSync(dir, { recursive: true })
    // 1400 paths of about 810 bytes each: a listing of about 1.13 MiB.
    for (let i = 0; i < 1400; i++) writeFileSync(join(dir, String(i).padStart(200, '0')), '')
    const result = align(f)
    expect(result.status, result.reason).toBe('updated')
    expect(remoteHead(f)).toBe(result.newHead)
  })

  it('names the spawn error when git cannot run', () => {
    const f = fixture()
    const bin = join(f.work, '..', 'bin')
    mkdirSync(bin)
    symlinkSync(process.execPath, join(bin, 'node'))
    const result = align(f, { remote: 'origin' }, { PATH: bin })
    expect(result.status).toBe('error')
    expect(result.reason).toContain('spawnSync git ENOENT')
  })

  // #629 AC2, F-1: fail only the selected Git spawn so real rollback can run.
  it.each(['merge-base', 'merge', 'push'])('preserves the spawn error for git %s', command => {
    const f = fixture()
    const preload = join(f.work, '.git', 'fail-spawn.cjs')
    writeFileSync(
      preload,
      `const child = require('node:child_process')
const spawn = child.spawnSync
child.spawnSync = (file, args, options) => {
  if (file === 'git' && args[0] === ${JSON.stringify(command)} && args[1] !== '--abort') {
    return spawn(file, args, { ...options, env: { PATH: __dirname } })
  }
  return spawn(file, args, options)
}
require('node:module').syncBuiltinESMExports()
`,
    )
    const result = align(f, {}, { ...process.env, NODE_OPTIONS: `--require "${preload}"` })
    expect(result.status).toBe('error')
    expect(git(f.work, 'rev-parse', 'refs/heads/feature')).toBe(f.head)
    expect(git(f.work, 'symbolic-ref', 'HEAD')).toBe('refs/heads/feature')
    expect(remoteHead(f)).toBe(f.head)
    expect(result.reason).toContain('spawnSync git ENOENT')
  })
})

// #953: real Git base adoption and exact-head review synthesis.
const publisherPath = '../../dataset/.skills/capability/workflow/scripts/pr-state.mjs'
const { conclude, synthesize } = await import(publisherPath)
describe('adopted review policy with real Git custody', () => {
  const head = 'a'.repeat(40)
  function fixture({
    explicit = 'false',
    enforcement = 'disabled',
    workingText,
    matrixText,
  }: {
    explicit?: string
    enforcement?: string
    workingText?: string
    matrixText?: string
  } = {}) {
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
      workingText ?? '- **Review enforcement**: `' + enforcement + '` (fixture)\n',
    )
    writeFileSync(
      join(root, '.pair/adoption/tech/risk-matrix.md'),
      matrixText ?? '## Overrides\n- tier.red.explicit-approval: ' + explicit + '\n',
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
    hostDetailsError?: string
    fallbackHead?: string
    token?: { valid: boolean; edited?: boolean; app?: boolean }
    reviewIdentity?: (input: object) => string | null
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
      workflowPrDetails: () => {
        if (options.hostDetailsError)
          throw Object.assign(new Error(options.hostDetailsError), {
            kind: options.hostDetailsError,
          })
        return { ...target, head: options.moved && ++reads > 1 ? 'b'.repeat(40) : head }
      },
      prHead: () => options.fallbackHead ?? head,
      workflowCi: () => options.gates ?? 'green',
      workflowReviewPolicy: () => ({ ...target, policy: options.hostPolicy ?? 'unprotected' }),
      workflowReviews: () => options.approvals ?? [],
      workflowReviewIdentity: options.reviewIdentity ?? (() => 'reviewer-bot'),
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

  it.each([
    { explicit: 'true', merged: false },
    { explicit: 'false', merged: true },
  ])('applies trusted red-tier policy at workflow merge (%j, R985-01)', ({ explicit, merged }) => {
    const { root, base } = fixture({ explicit })
    // Both working trees propose a waiver. Only the base policy can grant it.
    writeFileSync(
      join(root, '.pair/adoption/tech/risk-matrix.md'),
      '- tier.red.explicit-approval: false\n',
    )
    const bin = join(root, 'gh')
    const receipt = join(root, 'merged')
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const endpoint = args.find(arg => arg.startsWith('repos/')) ?? ''
const repo = { full_name: 'fixture/repo' }
const receipt = ${JSON.stringify(receipt)}
const pr = {
  number: 42, user: { login: 'author' }, body: 'Closes #931', state: 'open',
  head: { sha: '${head}', ref: 'feature', repo }, base: { sha: '${base}', ref: 'main', repo },
  merged: fs.existsSync(receipt), merge_commit_sha: '${base}',
}
let result
if (args[0] === 'api' && args.includes('PUT') && endpoint.endsWith('/pulls/42/merge')) {
  const data = JSON.parse(fs.readFileSync(0, 'utf8'))
  if (data.sha !== pr.head.sha) throw new Error('Expected a merge pinned to the reviewed head')
  fs.writeFileSync(receipt, data.sha)
  result = { merged: true }
} else if (endpoint.endsWith('/pulls/42')) result = pr
else if (endpoint.includes('/pulls?state=all')) result = [pr]
else if (endpoint.endsWith('/branches/main')) result = { commit: { sha: '${base}' }, protected: false }
else if (endpoint.includes('/protection')) {
  console.error('gh: Branch not protected (HTTP 404)')
  process.exit(1)
} else if (endpoint.includes('/rules/branches/main') || endpoint.includes('/reviews') || endpoint.endsWith('/comments')) result = []
else if (endpoint.endsWith('/labels')) result = [{ name: 'risk:red' }]
else if (endpoint.includes('/actions/variables')) process.exit(0)
else if (endpoint.includes('/actions/runs')) result = { workflow_runs: [] }
else if (endpoint.includes('/check-runs')) result = { check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] }
else if (endpoint.includes('/status?')) result = { statuses: [] }
else { console.error('unexpected gh command: ' + args.join(' ')); process.exit(1) }
if (result !== undefined) console.log(JSON.stringify(result))
`,
      { mode: 0o700 },
    )
    const script = resolve('dataset/.skills/capability/workflow/scripts/workflow-facts.mjs')
    const input = { pr: 42, head, root, approval: 'none' }
    const run = spawnSync(process.execPath, [script, 'merge', '931', JSON.stringify(input)], {
      cwd: root,
      env: { ...process.env, PAIR_GH_BIN: bin },
      encoding: 'utf8',
    })
    expect(run.status, run.stderr).toBe(0)
    expect(existsSync(receipt)).toBe(merged)
    expect(JSON.parse(run.stdout)).toMatchObject(
      merged ? { merged: true } : { status: 'failed', reason: 'pr-not-ready-to-merge' },
    )
  })

  describe('adopted review policy publication cases', () => {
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

    it.each([
      { matrixText: '## Overrides\n- tier.red.explicit-approval: false true\n' },
      {
        matrixText:
          '## Overrides\n- tier.red.explicit-approval: false\n* tier.red.explicit-approval: true\n',
      },
      {
        matrixText:
          '## Overrides\n- tier.red.explicit-approval: false\n+ tier.red.explicit-approval: true\n',
      },
      { workingText: '<!--\n- **Review enforcement**: `disabled`\n-->\n' },
      { workingText: '```md\n- **Review enforcement**: `disabled`\n```\n' },
      { workingText: '- **Review enforcement**: `disabled` enabled\n' },
      { matrixText: '## Overrides\n- tier.red.explicit-approval: true — example: false\n' },
      {
        matrixText:
          '## Overrides\n- tier.red.explicit-approval: false\n- *tier.red.explicit-approval*: true\n',
      },
      { workingText: '- **Review enforcement**: `enabled` — example: `disabled`\n' },
    ])('fails closed against malformed, competing or inactive policy %j', policy => {
      const t = publish(fixture(policy))
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    })

    it('does not let a proposed removal of configured review identity count a machine approval', async () => {
      const githubPath = '../../dataset/.skills/capability/workflow/scripts/host/github.mjs'
      const githubAdapter = (await import(githubPath)).default
      const f = fixture({
        explicit: 'true',
        workingText: '- **Review enforcement**: `enabled`\n- **Review identity**: `bot-user`\n',
      })
      const proposed = '- **Review enforcement**: `enabled`\n'
      writeFileSync(join(f.root, '.pair/adoption/tech/way-of-working.md'), proposed)
      const bin = join(f.root, 'gh')
      writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
      const adapter = githubAdapter.instantiate({ ghBin: bin, wayOfWorking: proposed })
      const t = publish({
        ...f,
        reviewIdentity: input => adapter.workflowReviewIdentity(input),
        approvals: [{ login: 'machine-user', state: 'APPROVED', head, human: true }],
      })
      t.run()
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    })

    it('anchors identity to the declared value, not rationale examples', () => {
      const f = fixture({
        workingText:
          '- **Review enforcement**: `enabled`\n- **Review identity**: `app` — example: `bot-user`\n',
      })
      const asset = resolve('dataset/.pair/knowledge/assets/pr-state.sh')
      const value = execFileSync(
        'bash',
        ['-c', 'source "$1"; trusted_review_identity "$2"', 'fixture', asset, f.base],
        { cwd: f.root, encoding: 'utf8' },
      ).trim()
      expect(value).toBe('app')
    })

    it('publishes technical result but never ready for exact-head unsupported host', () => {
      const t = publish({ ...fixture(), hostDetailsError: 'not-implemented' })
      t.run()
      expect(t.status).toEqual(['success'])
      expect(t.labels).toEqual(['pr-state:to-be-reviewed'])
    })

    it('rejects unsupported-host fallback on a different head', () => {
      const t = publish({
        ...fixture(),
        hostDetailsError: 'not-implemented',
        fallbackHead: 'b'.repeat(40),
      })
      expect(t.run).toThrow()
      expect(t.status).toEqual([])
      expect(t.labels).toEqual([])
    })

    it('does not treat arbitrary observation failure as unsupported host', () => {
      const t = publish({ ...fixture(), hostDetailsError: 'failed' })
      expect(t.run).toThrow()
      expect(t.status).toEqual([])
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
})
