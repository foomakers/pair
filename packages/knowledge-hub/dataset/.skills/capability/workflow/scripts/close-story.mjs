import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkDodBoxes, stateMapping } from './board-sync.mjs'
import { reconcileMergedWorktree, listWorktrees, worktreeGitEnv } from './worktree.mjs'

const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

const defaultGit = (args, cwd) => {
  const r = spawnSync('git', args, {
    encoding: 'utf8', cwd, env: worktreeGitEnv(),
    ...(args[0] === 'ls-remote' && {
      timeout: 30_000,
      env: { ...worktreeGitEnv(), GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
    }),
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '').trim() }
}

// The `owner/name` of `origin` (URL or scp form), or null (a local path, no remote). Host-neutral: this file names no host.
const repoFromRemote = (git, root) => {
  const r = git(['remote', 'get-url', 'origin'], root)
  const m = r.status === 0 ? /^(?:[A-Za-z+]+:\/\/[^/\s]+\/|[^@\s]+@[^:\s]+:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(r.stdout).trim()) : null
  return m ? m[1] : null
}

export function closeStory({ hosts, story, pr, repo, branch, proof, root = process.cwd(), git = defaultGit, refreshBase = true, fs = { exists: existsSync, rm: rmSync } }) {
  const steps = {}
  const run = (name, fn) => {
    try {
      steps[name] = fn()
    } catch (e) {
      steps[name] = { ok: false, error: e?.message ?? String(e) }
    }
  }
  // Post-merge: the PR sheds its premerge state labels (US-599). Host without the capability: explicit skip, never a fake success.
  run('prState', () => {
    if (pr === undefined || typeof hosts.code?.clearPrState !== 'function') return { ok: true, skipped: true }
    const r = hosts.code.clearPrState({ pr, repo })
    return r.confirmed ? { ok: true, removed: r.removed } : { ok: false, error: r.error ?? 'premerge labels not confirmed absent' }
  })
  run('dod', () => {
    const { body } = hosts.pm.readCard(story, { repo })
    const next = checkDodBoxes(body)
    if (next === body) return { ok: true, changed: false }
    hosts.pm.updateCard({ repo, id: story, body: next })
    return { ok: true, changed: true }
  })
  let closed = [String(story)]
  run('close', () => {
    const r = hosts.pm.closeAndCascade({ id: story, repo })
    closed = r.closed ?? closed
    return { ok: true, closed, stoppedAt: r.stoppedAt ?? null }
  })
  run('epic', () => {
    if (typeof hosts.pm.syncEpic !== 'function') return { ok: true, skipped: true }
    const r = hosts.pm.syncEpic({ id: story, repo })
    if (r.gap === 'parent-absent') return { ok: true, skipped: true, gap: r.gap }
    return { ok: r.confirmed, ...r }
  })
  run('board', () => {
    const wow = join(root, '.pair', 'adoption', 'tech', 'way-of-working.md')
    const done = stateMapping(existsSync(wow) ? readFileSync(wow, 'utf8') : '').Done
    if (!done) return { ok: false, error: 'State Mapping has no Done board state' }
    const per = closed.map(id => {
      const membership = typeof hosts.pm.ensureBoardMembership === 'function' ? hosts.pm.ensureBoardMembership({ id, repo }) : { confirmed: true }
      return { id, ...(membership.confirmed ? hosts.pm.setBoardState({ id, state: done, repo }) : { confirmed: false, error: membership.error ?? 'membership not confirmed' }) }
    })
    const bad = per.filter(p => !p.confirmed)
    return { ok: bad.length === 0, per, ...(bad.length ? { error: bad.map(b => `#${b.id}: ${b.error}`).join('; ') } : {}) }
  })
  run('branch', () => {
    if (!steps.close?.ok || !closed.map(String).includes(String(story))) return { ok: false, error: 'card closure not confirmed; local worktree and branch left in place' }
    if (!branch) return { ok: false, error: 'no --branch given: branch and worktree left in place' }
    if (!SAFE_REF_RE.test(branch)) {
      // Valid git refs outside SAFE_REF (a `#`, from a pre-template implement stage) are never handed to git or an adapter; the
      // cleanup is named, with the one command that is safe: the REST ref delete (NOT `git push --delete` — that runs the
      // pre-push gate; NOT a rename — renaming a PR's head branch closes the PR). Encoded per segment, single-quoted.
      const slug = repo ?? repoFromRemote(git, root)
      const manual = `branch-cleanup-manual: unsafe branch name ${JSON.stringify(branch)} left in place`
      if (!slug) return { ok: false, status: 'branch-cleanup-manual', error: `${manual} — repo unknown (no --repo, origin is not an owner/name remote): delete it by hand through the code host's ref API` }
      const ref = String(branch).split('/').map(encodeURIComponent).join('/')
      const command = `gh api -X DELETE '${`repos/${slug}/git/refs/heads/${ref}`.replace(/'/g, `'\\''`)}'`
      return { ok: false, status: 'branch-cleanup-manual', command, error: `${manual} — delete it by hand: ${command}` }
    }
    const notes = []
    if (!proof || proof.branch !== branch) return { ok: false, error: 'exact merged PR proof unavailable' }
    // A branch can have been reused after the PR merged. Validate before local
    // cleanup, then again immediately before the existing remote ref deletion.
    const checkRemoteHead = () => {
      const remote = git(['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`], root)
      if (remote.status !== 0 && remote.status !== 2) return { error: 'remote branch head unverified; leave branch' }
      if (remote.status === 0 && remote.stdout.trim().split(/\s+/)[0] !== proof.head)
        return { error: 'remote branch moved after merge; leave branch' }
      return { absent: remote.status === 2 }
    }
    const before = checkRemoteHead()
    if (before.error) return { ok: false, error: before.error, notes }
    const cleanup = reconcileMergedWorktree({ main: root, card: String(story), proof, refreshBase, allowOwnLock: true })
    if (!cleanup.ok) return { ok: false, error: cleanup.reason, notes }
    if (cleanup.removed) notes.push(`worktree ${cleanup.path} removed`)
    const remoteHead = checkRemoteHead()
    if (remoteHead.error) return { ok: false, error: remoteHead.error, notes }
    if (remoteHead.absent) notes.push('remote branch already gone')
    else if (typeof hosts.code?.deleteBranch === 'function') {
      // The host API, never `git push --delete`: that runs the local pre-push quality gate.
      try {
        const r = hosts.code.deleteBranch({ branch, repo })
        notes.push(r?.deleted ? 'remote branch deleted' : 'remote branch already gone')
      } catch (e) {
        return { ok: false, error: `remote branch not deleted: ${e?.message ?? e}`, notes }
      }
    } else {
      // No host route: a pure ref deletion pushes no commit, so the commit-quality gate has nothing to judge.
      const remote = git(['push', '--no-verify', 'origin', '--delete', branch], root)
      if (remote.status !== 0 && !/remote ref does not exist|unable to delete .*: remote ref/i.test(remote.stderr)) return { ok: false, error: `remote branch not deleted: ${remote.stderr}`, notes }
      notes.push(remote.status === 0 ? 'remote branch deleted' : 'remote branch already gone')
    }
    const exists = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root).status === 0
    if (exists) {
      // A squash merge is not ancestral. Compare-and-delete the exact PR head
      // only after confirming no registered checkout still holds that branch.
      if (listWorktrees(root).some(row => row.branch === branch)) return { ok: false, error: 'branch still checked out; leave branch', notes }
      const local = git(['update-ref', '-d', `refs/heads/${branch}`, proof.head], root)
      if (local.status !== 0) return { ok: false, error: `local branch not deleted: ${local.stderr}`, notes }
      notes.push('local branch deleted')
    } else notes.push('local branch already gone')
    return { ok: true, notes }
  })
  run('checkpoint', () => {
    if (!steps.branch?.ok) return { ok: true, removed: false, reason: 'cleanup incomplete; preserve recovery evidence' }
    const p = join(root, '.pair', 'working', 'checkpoints', `${story}.md`)
    if (!fs.exists(p)) return { ok: true, removed: false }
    fs.rm(p)
    return { ok: true, removed: true }
  })
  const failedSteps = Object.entries(steps).filter(([, v]) => v.ok === false)
  return { cascaded: failedSteps.length === 0, steps, ...(failedSteps.length ? { reason: `post-merge closure unfinished: ${failedSteps.map(([k, v]) => `${k} (${v.error})`).join('; ')}` } : {}) }
}
