import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkDodBoxes, stateMapping } from './board-sync.mjs'

const SAFE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/

const defaultGit = (args, cwd) => {
  const r = spawnSync('git', args, { encoding: 'utf8', cwd })
  return { status: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '').trim() }
}

function worktreeHolding({ git, branch, root }) {
  const out = git(['worktree', 'list', '--porcelain'], root)
  if (out.status !== 0) return { error: out.stderr }
  let path
  for (const line of out.stdout.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9)
    if (line === `branch refs/heads/${branch}`) return { path }
  }
  return { path: null }
}

// The `owner/name` of `origin` (URL or scp form), or null (a local path, no remote). Host-neutral: this file names no host.
const repoFromRemote = (git, root) => {
  const r = git(['remote', 'get-url', 'origin'], root)
  const m = r.status === 0 ? /^(?:[A-Za-z+]+:\/\/[^/\s]+\/|[^@\s]+@[^:\s]+:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(r.stdout).trim()) : null
  return m ? m[1] : null
}

export function closeStory({ hosts, story, pr, repo, branch, root = process.cwd(), git = defaultGit, fs = { exists: existsSync, rm: rmSync } }) {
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
    const held = worktreeHolding({ git, branch, root })
    if (held.error) return { ok: false, error: `git worktree list failed: ${held.error}` }
    if (held.path && held.path !== root) {
      const rm = git(['worktree', 'remove', held.path], root)
      if (rm.status !== 0) return { ok: false, error: `worktree ${held.path} not removed: ${rm.stderr}`, notes }
      notes.push(`worktree ${held.path} removed`)
    }
    if (typeof hosts.code?.deleteBranch === 'function') {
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
      // The PR is verified merged: a squash merge leaves the branch "unmerged" to git, hence -D.
      const local = git(['branch', '-D', branch], root)
      if (local.status !== 0) return { ok: false, error: `local branch not deleted: ${local.stderr}`, notes }
      notes.push('local branch deleted')
    } else notes.push('local branch already gone')
    return { ok: true, notes }
  })
  run('checkpoint', () => {
    const p = join(root, '.pair', 'working', 'checkpoints', `${story}.md`)
    if (!fs.exists(p)) return { ok: true, removed: false }
    fs.rm(p)
    return { ok: true, removed: true }
  })
  const failedSteps = Object.entries(steps).filter(([, v]) => v.ok === false)
  return { cascaded: failedSteps.length === 0, steps, ...(failedSteps.length ? { reason: `post-merge closure unfinished: ${failedSteps.map(([k, v]) => `${k} (${v.error})`).join('; ')}` } : {}) }
}
