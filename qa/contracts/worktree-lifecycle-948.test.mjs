import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(
  new URL(
    '../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts/worktree.mjs',
    import.meta.url,
  ),
)
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const invoke = (...args) => {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}
const setup = t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pair-lifecycle-948-')))
  t.after(() => rmSync(temp, { force: true, recursive: true }))
  const repo = name => {
    const path = join(temp, name)
    mkdirSync(path)
    git(path, 'init', '-b', 'main')
    git(path, 'config', 'user.name', 'Pair QA')
    git(path, 'config', 'user.email', 'test@example.invalid')
    writeFileSync(join(path, 'base.txt'), 'base\n')
    git(path, 'add', '.')
    git(path, 'commit', '-m', 'base')
    return path
  }
  return { temp, repo }
}
const add = (main, path, branch) => {
  git(main, 'worktree', 'add', '-b', branch, path, 'main')
  return path
}
const inventory = main => invoke('inventory', '--main', main)

test('inventory is read-only, distinguishes missing registrations and protects foreign and locked trees', t => {
  const { temp, repo } = setup(t)
  const main = repo('a')
  const root = join(temp, 'custom root')
  writeFileSync(join(main, 'pair.config.json'), JSON.stringify({ worktreeRoot: root }))
  const owned = add(main, join(root, '948'), 'feature/US-948-test')
  const missing = add(main, join(root, '949'), 'feature/US-949-test')
  const foreign = add(main, join(temp, 'manual'), 'unmanaged')
  rmSync(missing, { recursive: true })
  git(main, 'worktree', 'lock', owned)
  writeFileSync(join(owned, 'user-draft.txt'), 'preserve')
  const before = git(main, 'worktree', 'list', '--porcelain')
  const result = inventory(main)
  const by = path => result.entries.find(row => row.path === path)
  assert.equal(by(main).state, 'main')
  assert.equal(by(owned).state, 'locked')
  assert.equal(by(missing).state, 'missing')
  assert.equal(by(missing).bytes, 0)
  assert.equal(by(foreign).state, 'unmanaged')
  assert.equal(git(main, 'worktree', 'list', '--porcelain'), before)
  assert.equal(existsSync(join(owned, 'user-draft.txt')), true)
  const reused = invoke(
    'worktree',
    '--main',
    main,
    '--story',
    '948',
    '--branch',
    'feature/US-948-test',
    '--base',
    'main',
  )
  assert.equal(reused.reused, true)
  assert.equal(existsSync(join(owned, 'user-draft.txt')), true)
})

test('parallel sibling repositories with identical card ids retain independent local roots', async t => {
  const { temp, repo } = setup(t)
  const a = repo('a')
  const b = repo('b')
  const ap = add(a, join(temp, 'pair-worktrees/a/948'), 'feature/US-948-test')
  const bp = add(b, join(temp, 'pair-worktrees/b/948'), 'feature/US-948-test')
  const aa = inventory(a)
  const bb = inventory(b)
  assert.equal(aa.entries.find(row => row.path === ap).card, '948')
  assert.equal(bb.entries.find(row => row.path === bp).card, '948')
  assert.equal(
    aa.entries.some(row => row.path === bp),
    false,
  )
  assert.equal(
    bb.entries.some(row => row.path === ap),
    false,
  )
  const parallel = main =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        script,
        'worktree',
        '--main',
        main,
        '--story',
        '948',
        '--branch',
        'feature/US-948-test',
        '--base',
        'main',
      ])
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', data => (stdout += data))
      child.stderr.on('data', data => (stderr += data))
      child.on('error', reject)
      child.on('close', code => {
        try {
          assert.equal(code, 0, stderr)
          resolve(JSON.parse(stdout))
        } catch (error) {
          reject(error)
        }
      })
    })
  const beforeA = git(a, 'worktree', 'list', '--porcelain')
  const beforeB = git(b, 'worktree', 'list', '--porcelain')
  writeFileSync(join(ap, 'parked.txt'), 'do not delete')
  const [first, second] = await Promise.all([parallel(a), parallel(b)])
  assert.equal(first.reused, true)
  assert.equal(first.path, ap)
  assert.equal(second.reused, true)
  assert.equal(second.path, bp)
  assert.equal(git(a, 'worktree', 'list', '--porcelain'), beforeA)
  assert.equal(git(b, 'worktree', 'list', '--porcelain'), beforeB)
  assert.equal(existsSync(join(ap, 'parked.txt')), true)
})

const lifecycle = await import(
  fileURLToPath(
    new URL(
      '../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts/worktree.mjs',
      import.meta.url,
    ),
  )
)
const mergedFixture = t => {
  const { temp, repo } = setup(t)
  const main = repo('fixture')
  const root = join(temp, 'pair-worktrees/fixture')
  const branch = 'feature/US-948-test'
  const path = add(main, join(root, '948'), branch)
  writeFileSync(join(path, 'feature.txt'), 'feature')
  writeFileSync(join(path, 'package.json'), '{}')
  writeFileSync(join(path, '.gitignore'), 'node_modules/\ndist/\n')
  git(path, 'add', '.')
  git(path, 'commit', '-m', 'feature')
  const head = git(path, 'rev-parse', 'HEAD')
  git(main, 'merge', '--squash', branch)
  git(main, 'commit', '-m', 'squash')
  const mergeCommit = git(main, 'rev-parse', 'HEAD')
  git(main, 'remote', 'add', 'origin', 'https://github.com/example/fixture.git')
  git(main, 'update-ref', 'refs/remotes/origin/main', mergeCommit)
  const proof = {
    merged: true,
    branch,
    head,
    mergeCommit,
    base: 'main',
    headRepository: 'example/fixture',
    baseRepository: 'example/fixture',
    headRepositoryUrl: 'https://github.com/example/fixture.git',
    baseRepositoryUrl: 'https://github.com/example/fixture.git',
  }
  return { main, root, branch, path, proof }
}

test('real squash merge is recognized by exact head and integrated merge commit; removal is repeatable', t => {
  const { main, path, proof } = mergedFixture(t)
  assert.equal(
    spawnSync('git', ['merge-base', '--is-ancestor', proof.head, proof.mergeCommit], { cwd: main })
      .status,
    1,
  )
  const first = lifecycle.reconcileMergedWorktree({ main, card: '948', proof })
  assert.equal(first.ok, true, first.reason)
  assert.equal(existsSync(path), false)
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, true)
})

test('moved head, untracked work, ignored private data, and locked worktree are preserved', t => {
  const { main, path, branch, proof } = mergedFixture(t)
  writeFileSync(join(path, 'draft.txt'), 'keep me')
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  assert.equal(existsSync(join(path, 'draft.txt')), true)
  rmSync(join(path, 'draft.txt'))
  // Git excludes ignored files even though they can contain personal work.
  const exclude = git(main, 'rev-parse', '--git-path', 'info/exclude')
  writeFileSync(join(main, exclude), '*.private\n')
  writeFileSync(join(path, 'note.private'), 'keep me too')
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  assert.equal(existsSync(join(path, 'note.private')), true)
  rmSync(join(path, 'note.private'))
  git(main, 'worktree', 'lock', path)
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  git(main, 'worktree', 'unlock', path)
  git(path, 'commit', '--allow-empty', '-m', 'unmerged work')
  assert.notEqual(git(path, 'rev-parse', 'HEAD'), proof.head)
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  assert.equal(git(path, 'branch', '--show-current'), branch)
})

test('hidden tracked edits and nested ignored private data are preserved', t => {
  const { main, path, proof } = mergedFixture(t)
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    git(path, 'update-index', `--${flag}`, 'feature.txt')
    writeFileSync(join(path, 'feature.txt'), 'private tracked edit')
    assert.equal(git(path, 'status', '--porcelain'), '')
    const result = lifecycle.reconcileMergedWorktree({ main, card: '948', proof })
    assert.equal(result.ok, false)
    assert.match(result.reason, /index-hides-tracked-paths/)
    assert.equal(existsSync(join(path, 'feature.txt')), true)
    git(path, 'update-index', `--no-${flag}`, 'feature.txt')
    git(path, 'checkout', '--', 'feature.txt')
  }
  mkdirSync(join(path, 'dist'))
  writeFileSync(join(path, 'dist/.env.private'), 'irreplaceable')
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.equal(
    lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).reason,
    'ignored-work-unverified',
  )
  assert.equal(existsSync(join(path, 'dist/.env.private')), true)
})

test('inventory never executes repository fsmonitor or configured content filter', t => {
  const { main, path } = mergedFixture(t)
  const marker = join(main, 'executed-marker')
  const script = join(dirname(main), 'untrusted-helper.sh')
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\ncat\n`)
  chmodSync(script, 0o755)
  git(main, 'config', 'core.fsmonitor', script)
  assert.equal(inventory(main).entries.find(row => row.path === path).state, 'retained')
  assert.equal(existsSync(marker), false)
  git(main, 'config', '--unset', 'core.fsmonitor')
  writeFileSync(join(path, '.gitattributes'), 'feature.txt filter=fixture\n')
  git(path, 'add', '.gitattributes')
  git(path, 'commit', '-m', 'attributes')
  git(main, 'config', 'filter.fixture.clean', script)
  const row = inventory(main).entries.find(row => row.path === path)
  assert.equal(row.reason, 'filtered-tracked-content-unverified')
  assert.equal(existsSync(marker), false)
})

test('wrong card and foreign push URL are rejected even with no local branch', t => {
  const { main, path, proof } = mergedFixture(t)
  const wrong = lifecycle.reconcileMergedWorktree({
    main,
    card: '948',
    proof: { ...proof, branch: 'feature/US-999-other' },
  })
  assert.equal(wrong.reason, 'card-branch-identity-unverified')
  git(main, 'remote', 'set-url', '--push', 'origin', 'https://foreign.invalid/example/fixture.git')
  assert.equal(
    lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).reason,
    'authoritative-merge-integration-unverified',
  )
  assert.equal(existsSync(path), true)
})

test('reconcile prunes only the verified missing registration, leaving unrelated orphan intact', t => {
  const { main, root, path, proof } = mergedFixture(t)
  const other = add(main, join(root, '999'), 'feature/US-999-unknown')
  rmSync(path, { recursive: true })
  rmSync(other, { recursive: true })
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, true)
  const remaining = git(main, 'worktree', 'list', '--porcelain')
  assert.ok(remaining.includes(other))
  assert.ok(!remaining.includes(path))
})

test('active process, interrupted run and foreign lock cannot be reclaimed', async t => {
  const { main, path, proof } = mergedFixture(t)
  const active = spawn('sleep', ['15'], { cwd: path, stdio: 'ignore' })
  t.after(() => active.kill())
  await new Promise((resolve, reject) => {
    active.once('spawn', resolve)
    active.once('error', reject)
  })
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  active.kill()
  await new Promise(resolve => active.once('close', resolve))
  const run = join(main, '.pair/working/runs/delivery-948')
  mkdirSync(run, { recursive: true })
  writeFileSync(
    join(run, 'state.json'),
    JSON.stringify({ card: '948', steps: { implement: { state: 'failed' } } }),
  )
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  writeFileSync(
    join(run, 'state.json'),
    JSON.stringify({ card: '948', steps: { approval: { state: 'needs-decision' } } }),
  )
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  writeFileSync(
    join(run, 'state.json'),
    JSON.stringify({ card: '948', steps: { merge: { state: 'ok' } } }),
  )
  const lock = join(main, '.pair/working/automation/locks/948')
  mkdirSync(lock, { recursive: true })
  writeFileSync(
    join(lock, 'holder.json'),
    JSON.stringify({ card: '948', host: 'another-machine.invalid', pid: 1 }),
  )
  assert.equal(lifecycle.reconcileMergedWorktree({ main, card: '948', proof }).ok, false)
  assert.equal(existsSync(path), true)
})

test('unintegrated or unknown merged head is refused before any cleanup', t => {
  const { main, path, proof } = mergedFixture(t)
  assert.equal(
    lifecycle.reconcileMergedWorktree({
      main,
      card: '948',
      proof: { ...proof, mergeCommit: 'a'.repeat(40) },
    }).ok,
    false,
  )
  assert.equal(
    lifecycle.reconcileMergedWorktree({ main, card: '948', proof: { ...proof, merged: false } }).ok,
    false,
  )
  assert.equal(
    lifecycle.reconcileMergedWorktree({
      main,
      card: '948',
      proof: { ...proof, headRepository: 'fork/fixture' },
    }).ok,
    false,
  )
  assert.equal(
    lifecycle.reconcileMergedWorktree({
      main,
      card: '948',
      proof: { ...proof, baseRepositoryUrl: 'https://foreign.invalid/example/fixture.git' },
    }).ok,
    false,
  )
  assert.equal(existsSync(path), true)
})

const { closeStory } = await import(
  fileURLToPath(
    new URL(
      '../../packages/knowledge-hub/dataset/.skills/capability/workflow/scripts/close-story.mjs',
      import.meta.url,
    ),
  )
)
function closureFixture(t) {
  const { main, path, branch, proof } = mergedFixture(t)
  const working = join(main, '.pair/working')
  const run = join(working, 'runs/delivery-948')
  const locks = join(working, 'automation/locks/948')
  mkdirSync(run, { recursive: true })
  mkdirSync(locks, { recursive: true })
  mkdirSync(join(working, 'checkpoints'), { recursive: true })
  const checkpoint = join(working, 'checkpoints/948.md')
  writeFileSync(checkpoint, 'recover me')
  mkdirSync(join(main, '.pair/adoption/tech'), { recursive: true })
  writeFileSync(
    join(main, '.pair/adoption/tech/way-of-working.md'),
    '## State Mapping\n\n| Board State | Macrostate |\n| --- | --- |\n| Done | Done |\n',
  )
  writeFileSync(
    join(run, 'state.json'),
    JSON.stringify({ card: '948', steps: { merge: { state: 'running' } } }),
  )
  const holder = { pid: process.ppid, host: hostname() }
  writeFileSync(join(run, 'run.lock'), JSON.stringify(holder))
  writeFileSync(join(locks, 'holder.json'), JSON.stringify({ ...holder, card: '948' }))
  const hosts = {
    pm: {
      readCard: (_id, { fields } = {}) =>
        fields
          ? { state: 'CLOSED', stateReason: 'COMPLETED' }
          : { body: '## Story Statement\nDone' },
      closeAndCascade: () => ({ closed: [948], stoppedAt: null }),
      setBoardState: () => ({ confirmed: true }),
    },
    code: {
      deleteBranch: () => {
        throw new Error('remote branch already absent; no API call needed')
      },
    },
  }
  return { main, path, branch, proof, checkpoint, hosts }
}

test('actual closure path preserves checkpoint on failed cleanup and retries a squash safely', t => {
  const { main, path, branch, proof, checkpoint, hosts } = closureFixture(t)
  const fakeRemote = (args, cwd) => {
    if (args[0] === 'ls-remote') return { status: 2, stdout: '', stderr: '' }
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }
  const close = () =>
    closeStory({
      hosts,
      story: '948',
      branch,
      proof,
      root: main,
      git: fakeRemote,
      refreshBase: false,
    })
  const realRead = hosts.pm.readCard
  hosts.pm.readCard = () => ({ body: '## Story Statement\nDone' })
  assert.equal(close().steps.branch.ok, false)
  assert.equal(existsSync(path), true)
  assert.equal(existsSync(checkpoint), true)
  hosts.pm.readCard = realRead
  writeFileSync(join(path, 'keep.txt'), 'draft')
  const blocked = close()
  assert.equal(blocked.steps.branch.ok, false)
  assert.equal(existsSync(checkpoint), true)
  assert.equal(existsSync(join(path, 'keep.txt')), true)
  rmSync(join(path, 'keep.txt'))
  const completed = close()
  assert.equal(completed.cascaded, true, completed.reason)
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(checkpoint), false)
  assert.equal(
    spawnSync('git', ['rev-parse', '--verify', `refs/heads/${branch}`], { cwd: main }).status,
    128,
  )
  assert.equal(close().cascaded, true)
})

test('atomic remote lease refuses an intervening push and unsupported server without fallback', t => {
  for (const mode of ['moved', 'unsupported', 'exact']) {
    const { main, path, branch, proof, checkpoint, hosts } = closureFixture(t)
    const bare = join(dirname(main), 'bare.git')
    git(main, 'init', '--bare', bare)
    git(main, 'push', bare, `${proof.head}:refs/heads/${branch}`)
    let pushes = 0
    const transported = (args, cwd) => {
      if (args[0] === 'push') {
        pushes++
        assert.deepEqual(args, [
          'push',
          `--force-with-lease=refs/heads/${branch}:${proof.head}`,
          'origin',
          `:refs/heads/${branch}`,
        ])
        if (mode === 'unsupported') return { status: 1, stderr: 'server refuses lease', stdout: '' }
        if (mode === 'moved')
          git(main, 'push', '--force', bare, `${proof.mergeCommit}:refs/heads/${branch}`)
      }
      const call = ['push', 'ls-remote'].includes(args[0])
        ? args.map(v => (v === 'origin' ? bare : v))
        : args
      const result = spawnSync('git', call, { cwd, encoding: 'utf8' })
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    }
    const result = closeStory({
      hosts,
      story: '948',
      branch,
      proof,
      root: main,
      git: transported,
      refreshBase: false,
    })
    assert.equal(pushes, 1)
    if (mode === 'exact') {
      assert.equal(result.cascaded, true, result.reason)
      assert.equal(existsSync(checkpoint), false)
      assert.equal(
        spawnSync('git', ['--git-dir', bare, 'rev-parse', '--verify', `refs/heads/${branch}`])
          .status,
        128,
      )
    } else {
      assert.equal(result.cascaded, false)
      assert.equal(existsSync(checkpoint), true)
      assert.equal(
        git(bare, 'rev-parse', `refs/heads/${branch}`),
        mode === 'moved' ? proof.mergeCommit : proof.head,
      )
      assert.equal(git(main, 'rev-parse', `refs/heads/${branch}`), proof.head)
    }
    assert.equal(existsSync(path), false) // exact clean local work is separately proven
  }
})
