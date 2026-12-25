#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { hostname } from 'node:os'
import { pathToFileURL } from 'node:url'

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
const SAFE_REF = /^[A-Za-z0-9._\-/]+$/
const UNSAFE = /(^-)|(^\.)|(\.\.)|(\/\/)|(@\{)|([\s~^:?*[\\])/
const isSegment = v => typeof v === 'string' && SAFE_SEGMENT.test(v) && !v.includes('..')
const isRef = v =>
  typeof v === 'string' &&
  v.length > 0 &&
  SAFE_REF.test(v) &&
  !UNSAFE.test(v) &&
  !v.endsWith('/') &&
  !v.endsWith('.lock')
// A RELATIVE directory/file path a stage agent `cd`s into, creates worktrees under and aims
// `git worktree remove --force` at. Every component is a safe segment (so `;`, `&&`, spaces,
// backticks and `$(` cannot survive), never absolute, never starting with `-`. EXACTLY ONE leading
// `..` is legal, because pair's own default IS `../pair-worktrees` — the worktree root is a SIBLING
// of the repository by design. Anything deeper re-opens the escape one component to the left.
const isRelPath = v => {
  const parts = v.split('/')
  const rest = parts[0] === '..' ? parts.slice(1) : parts
  return (
    rest.length > 0 &&
    rest.every(p => p !== '.' && p !== '..' && /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(p))
  )
}
const must = (ok, halt, detail) => {
  if (!ok) fail(halt, detail)
}

const EMITTED = Symbol('emitted')
function emit(obj, code = 0) {
  process.stdout.write(JSON.stringify(obj) + '\n')
  process.exitCode = code
  throw EMITTED
}
class WorktreeHalt extends Error {
  constructor(halt, detail, extra) {
    super(detail)
    this.result = { halt, detail, ...extra }
  }
}
function fail(halt, detail, extra = {}) {
  // Library users must not emit a second JSON document from the CLI bridge.
  throw new WorktreeHalt(halt, detail, extra)
}

// A git hook may export repository-local environment variables. They must never
// redirect a probe or removal to the invoking checkout instead of the inspected one.
export function worktreeGitEnv() {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CEILING_DIRECTORIES', 'GIT_NAMESPACE'])
    delete env[key]
  return env
}
const safeReadConfig = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']
const git = (cwd, args) => spawnSync('git', [...safeReadConfig, ...args], { cwd, encoding: 'utf8', env: worktreeGitEnv() })
const gitOk = (cwd, args) => {
  const r = git(cwd, args)
  if (r.status !== 0) fail('git-failed', `git ${args.join(' ')}: ${String(r.stderr ?? '').trim()}`)
  return String(r.stdout ?? '').trim()
}
const samePath = (a, b) => {
  const real = p => {
    try {
      return realpathSync(p)
    } catch {
      return resolvePath(p)
    }
  }
  return real(a) === real(b)
}
const commonDir = cwd => {
  const result = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return result.status === 0 ? realpathSync(String(result.stdout).trim()) : null
}
const mainCheckout = cwd => {
  const common = commonDir(cwd)
  must(common !== null, 'main-invalid', `main is not a Git checkout: ${cwd}`)
  const dir = git(cwd, ['rev-parse', '--absolute-git-dir'])
  if (dir.status === 0 && samePath(String(dir.stdout).trim(), common)) {
    const top = git(cwd, ['rev-parse', '--show-toplevel'])
    must(top.status === 0, 'main-checkout-unresolved', `cannot resolve main checkout from ${cwd}`)
    return realpathSync(String(top.stdout).trim())
  }
  const config = git(cwd, ['config', '--path', '--get', 'pair.mainCheckout'])
  const declared = config.status === 0 ? String(config.stdout).trim() : null
  const candidate = declared || dirname(common)
  const top = isAbsolute(candidate) ? git(candidate, ['rev-parse', '--show-toplevel']) : null
  const candidateGit = top?.status === 0 ? git(candidate, ['rev-parse', '--absolute-git-dir']) : null
  must(top?.status === 0 && samePath(String(top.stdout).trim(), candidate) && candidateGit?.status === 0 && samePath(String(candidateGit.stdout).trim(), common), 'main-checkout-unresolved', `cannot resolve main checkout from ${cwd}; configure its absolute path with git config pair.mainCheckout <path>`)
  return realpathSync(candidate)
}
const defaultWorktreeRoot = main => join('..', 'pair-worktrees', basename(main))
const validWorktreeRoot = value =>
  value.length > 0 &&
  (isRelPath(value) ||
    (isAbsolute(value) &&
      value !== '/' &&
      !/[\x00-\x1f\x7f`$;&|<>'"\\]/.test(value) &&
      value.split('/').every(part => part !== '.' && part !== '..')))
function projectConfig(main) {
  const path = join(main, 'pair.config.json')
  if (!existsSync(path)) return undefined
  let config
  try {
    config = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(
      'worktree-root-invalid',
      `${path} cannot be parsed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return config
}
function resolveWorktreeRoot(main, rawRoot) {
  const canonicalMain = mainCheckout(main)
  const declared = rawRoot === undefined ? projectConfig(canonicalMain)?.worktreeRoot : rawRoot
  must(
    declared === undefined || typeof declared === 'string',
    'worktree-root-invalid',
    `worktreeRoot must be a string; received ${typeof declared}`,
  )
  const value = declared === undefined ? defaultWorktreeRoot(canonicalMain) : declared.trim()
  must(
    declared === undefined || validWorktreeRoot(value),
    'worktree-root-invalid',
    `worktreeRoot must be an absolute path, or a relative one built from safe segments with at most one leading \`..\`: ${JSON.stringify(value)} — refused before any worktree operation`,
  )
  return isAbsolute(value) ? resolvePath(value) : resolvePath(canonicalMain, value)
}

// ── worktree (AC-1, AC-9) ───────────────────────────────────────────────────────────────────
// `<worktreeRoot>/<story>` is the batch's own convention, so a cycle started by the engine and
// resumed in-session (or the reverse) lands in the same tree. Idempotent: an existing worktree on
// the SAME branch is reused, never added twice. An existing one on ANOTHER branch is a conflict —
// reported with both branch names, never adopted, never `--force`, and never a checkout switch:
// that tree may hold a human's uncommitted work.
function worktreeCommand(opts) {
  const { main, story, branch, base } = opts
  // The worktree root is half of the path `git worktree add` creates and `git worktree remove
  // --force <root>/<id>` later deletes, so it is judged BEFORE any directory exists — a HALT that
  // arrives after the `add` has already escaped is a report, not a validation. An ABSOLUTE root is
  // a caller naming a place and stays legal (spaces included); the RELATIVE form is the traversal
  // rule, and it is the engine's `isRelPath`, not a second, looser spelling of it.
  must(isSegment(String(story)), 'story-invalid', `--story must be one safe path segment: ${story}`)
  must(isRef(branch), 'branch-invalid', `--branch must be a git ref: ${branch}`)
  must(isRef(base), 'base-invalid', `--base must be a git ref: ${base}`)
  const root = resolveWorktreeRoot(main, opts['worktree-root'])
  must(existsSync(main), 'main-missing', `--main does not exist: ${main}`)
  const canonicalMain = mainCheckout(main)
  const path = join(root, String(story))

  const registered = listWorktrees(main)
  const found = registered.find(w => samePath(w.path, path))
  if (found) {
    const expectedIdentity = commonDir(canonicalMain)
    const actualIdentity = commonDir(path)
    const top = actualIdentity ? git(path, ['rev-parse', '--show-toplevel']) : null
    const actualBranch = actualIdentity ? git(path, ['symbolic-ref', '--quiet', 'HEAD']) : null
    if (!expectedIdentity || !actualIdentity || !samePath(expectedIdentity, actualIdentity) || top?.status !== 0 || !samePath(top.stdout.trim(), path) || actualBranch?.status !== 0 || actualBranch.stdout.trim() !== `refs/heads/${branch}`) {
      fail('worktree-conflict', `the registered worktree at ${path} does not match its repository, root, or branch; expected Git common dir ${expectedIdentity}, actual ${actualIdentity ?? '(not a Git worktree)'}; expected branch ${branch}, actual ${actualBranch?.status === 0 ? actualBranch.stdout.trim().replace(/^refs\/heads\//, '') : actualIdentity ? '(detached)' : '(unavailable)'}`, {
        path, expected: branch, actual: actualBranch?.status === 0 ? actualBranch.stdout.trim().replace(/^refs\/heads\//, '') : null, expectedIdentity, actualIdentity,
      })
    }
    if (found.branch === branch) return emit({ path, created: false, reused: true, branch })
    fail(
      'worktree-conflict',
      `the worktree at ${path} is checked out on ${found.branch ?? '(detached)'}, not on ${branch}; expected Git common dir ${expectedIdentity}, actual ${actualIdentity} — resolve it by hand; this never forces or switches a checkout`,
      {
        path,
        expected: branch,
        actual: found.branch ?? null,
        expectedIdentity,
        actualIdentity,
      },
    )
  }
  // A path that exists but is not a registered worktree is somebody else's directory.
  if (existsSync(path)) {
    const expectedIdentity = commonDir(canonicalMain)
    const actualIdentity = commonDir(path)
    fail(
      'worktree-conflict',
      `${path} is not a registered worktree of ${canonicalMain}; expected Git common dir ${expectedIdentity}, actual ${actualIdentity ?? '(not a Git worktree)'} — resolve it by hand`,
      { path, expected: branch, actual: null, expectedIdentity, actualIdentity },
    )
  }

  if (opts.inspect === true) return emit({ path, created: false, reused: false, available: true })
  mkdirSync(dirname(path), { recursive: true })
  // An existing card branch is the work in progress: check it out as it is, never `-B` it back to
  // the base. A branch only on origin is checked out from origin; only a new one starts at the base.
  const has = ref => git(main, ['rev-parse', '--verify', '--quiet', ref]).status === 0
  // Ask origin itself, not a remote-tracking ref of unknown age: a branch pushed from elsewhere is
  // fetched, one deleted upstream loses its stale tracking ref. Offline (or no origin) ⇒ local refs as they are.
  // Never prompt, never hang: a credential prompt or a dead network leaves the local refs as they are.
  const net = args =>
    spawnSync('git', args, {
      cwd: main,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...worktreeGitEnv(),
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10',
      },
    })
  const remote = net(['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`])
  if (remote.status === 0) {
    const fetched = net([
      'fetch',
      '-q',
      'origin',
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ])
    if (fetched.status !== 0)
      fail(
        'git-failed',
        `origin has ${branch} but fetching it failed — refusing to cut a second branch of the same name: ${String(fetched.stderr ?? '').trim()}`,
        { branch },
      )
  } else if (remote.status === 2) git(main, ['update-ref', '-d', `refs/remotes/origin/${branch}`])
  if (has(`refs/heads/${branch}`)) gitOk(main, ['worktree', 'add', '-q', path, branch])
  else if (has(`refs/remotes/origin/${branch}`))
    gitOk(main, ['worktree', 'add', '-q', '--track', '-b', branch, path, `origin/${branch}`])
  else gitOk(main, ['worktree', 'add', '-q', '-b', branch, path, base])
  return emit({ path, created: true, reused: false, branch })
}

// NUL output keeps paths containing spaces/newlines unambiguous. Preserve Git lock/prune
// evidence instead of inferring ownership from the directory's spelling.
export function listWorktrees(main) {
  const out = gitOk(main, ['worktree', 'list', '--porcelain', '-z'])
  const entries = []
  let cur = null
  for (const line of out.split('\0')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: null, detached: false, locked: false, prunable: false }
      entries.push(cur)
    } else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5)
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '')
    else if (cur && line === 'detached') cur.detached = true
    else if (cur && (line === 'locked' || line.startsWith('locked '))) cur.locked = true
    else if (cur && (line === 'prunable' || line.startsWith('prunable '))) cur.prunable = true
  }
  return entries
}

function pathState(path) {
  try {
    const st = lstatSync(path)
    return st.isDirectory() && !st.isSymbolicLink() ? 'present' : 'unsafe'
  } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : 'unknown'
  }
}

function bytesAt(path) {
  // Approximate allocated disk blocks; do not dereference symlinks or cross mount points.
  const du = spawnSync('du', ['-skx', path], { encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024 })
  const count = /^([0-9]+)\s/.exec(du.stdout ?? '')
  return du.status === 0 && count ? Number(count[1]) * 1024 : null
}

function workingArea(main) {
  const declared = projectConfig(main)?.working_path
  if (declared === undefined || declared === '') return join(main, '.pair', 'working')
  if (typeof declared !== 'string' || !isRelPath(declared) || declared.startsWith('..'))
    throw new Error('working_path is not a safe project-relative path')
  return resolvePath(main, declared)
}

function fileState(path) {
  try {
    const st = lstatSync(path)
    return st.isFile() && !st.isSymbolicLink() ? 'present' : 'unsafe'
  } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : 'unknown'
  }
}

function json(path) {
  if (fileState(path) !== 'present') throw new Error('unverified local state file')
  return JSON.parse(readFileSync(path, 'utf8'))
}

function runSafety(main, card, allowOwnLock = false) {
  let area
  try {
    area = workingArea(main)
    if (pathState(area) !== 'missing' && (pathState(area) !== 'present' || !realpathSync(area).startsWith(realpathSync(main) + '/')))
      return 'working-area-unverified'
  } catch {
    return 'working-area-unverified'
  }
  const lock = join(area, 'automation', 'locks', card)
  const lockState = pathState(lock)
  let ownRun = undefined
  let ownSession = undefined
  if (allowOwnLock && lockState === 'missing') return 'closure-card-lock-unverified'
  if (lockState !== 'missing') {
    if (!allowOwnLock || lockState !== 'present') return 'card-lock-present-or-unknown'
    try {
      const holder = json(join(lock, 'holder.json'))
      if (holder.card !== card || holder.host !== hostname()) return 'foreign-or-unknown-lock-owner'
      // Only the parent process that invokes the host bridge can own this closure.
      if (holder.session !== undefined) {
        const session = holder.session
        if (!isSegment(session.runId) || typeof session.token !== 'string' || !session.token) return 'unknown-session-card-lock-owner'
        ownSession = session
      } else if (holder.pid !== process.ppid) return 'other-card-lock-owner'
    } catch {
      return 'unreadable-card-lock'
    }
  }
  const paths = [...new Set([join(main, '.pair', 'working', 'runs'), join(area, 'runs')])]
  for (const runs of paths) {
    if (pathState(runs) === 'missing') continue
    if (pathState(runs) !== 'present') return 'unknown-runs-directory'
    try {
      for (const entry of readdirSync(runs, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) return 'unverified-run-directory-link'
        if (!entry.isDirectory()) continue
        const dir = join(runs, entry.name)
        const statePath = join(dir, 'state.json')
        const stateFile = fileState(statePath)
        if (stateFile === 'missing') {
          if (fileState(join(dir, 'run.lock')) !== 'missing') return 'unassociated-run-lock'
          continue
        }
        if (stateFile !== 'present') return 'unreadable-run-evidence'
        const state = json(statePath)
        if (typeof state.card !== 'string') return 'unassociated-run-state'
        if (state.card !== card) continue
        const runLock = join(dir, 'run.lock')
        if (fileState(runLock) !== 'missing') {
          if (!allowOwnLock) return 'run-lock-present'
          const holder = json(runLock)
          if (holder.host !== hostname() || holder.pid !== process.ppid || ownRun !== undefined)
            return 'other-or-unknown-run-lock-owner'
          if (ownSession && (basename(dir) !== ownSession.runId || holder.lease?.token !== ownSession.token ||
            (ownSession.runDirectory !== undefined && !samePath(dir, ownSession.runDirectory))))
            return 'session-run-lock-mismatch'
          ownRun = dir
          continue
        }
        if (!state.steps || !Object.keys(state.steps).length || !Object.values(state.steps).every(step => ['ok', 'skipped'].includes(step.state)))
          return 'unfinished-or-parked-run-evidence'
      }
    } catch {
      return 'unreadable-run-evidence'
    }
  }
  if (allowOwnLock && ownRun === undefined) return 'closure-run-lock-unverified'
  return null
}

function ownership(main, root, entry, allowOwnLock = false) {
  if (samePath(entry.path, main)) return { state: 'main', reason: 'primary-checkout' }
  const card = basename(entry.path)
  const local = pathState(entry.path)
  const owned = isSegment(card) && samePath(dirname(entry.path), root) &&
    (entry.branch === `feature/US-${card}` || entry.branch?.startsWith(`feature/US-${card}-`))
  if (!owned) return local === 'missing'
    ? { state: 'missing', reason: 'unmanaged-registration-only-no-directory' }
    : { state: 'unmanaged', reason: 'not-canonical-card-worktree' }
  if (local === 'missing') return { state: 'missing', card, reason: 'registration-only-no-directory' }
  if (local !== 'present') return { state: 'unknown', card, reason: 'path-unreadable-or-not-directory' }
  let actual
  try {
    actual = commonDir(entry.path)
    const top = git(entry.path, ['rev-parse', '--show-toplevel'])
    const branch = git(entry.path, ['symbolic-ref', '--quiet', 'HEAD'])
    if (!actual || !samePath(commonDir(main), actual) || top.status !== 0 || !samePath(top.stdout.trim(), entry.path) ||
      branch.status !== 0 || branch.stdout.trim() !== `refs/heads/${entry.branch}`)
      return { state: 'unknown', card, reason: 'repository-or-branch-mismatch' }
  } catch {
    return { state: 'unknown', card, reason: 'repository-identity-unreadable' }
  }
  if (entry.locked) return { state: 'locked', card, reason: 'git-worktree-lock' }
  const runs = runSafety(main, card, allowOwnLock)
  if (runs) return { state: 'retained', card, reason: runs }
  // Hidden-index flags deliberately suppress normal status evidence. Never infer
  // clean from assume-unchanged, skip-worktree, sparse checkout or submodules.
  const index = git(entry.path, ['ls-files', '-v', '-z'])
  if (index.status !== 0) return { state: 'unknown', card, reason: 'index-flags-unreadable' }
  if (index.stdout.split('\0').filter(Boolean).some(row => /^[a-zS]/.test(row)))
    return { state: 'retained', card, reason: 'index-hides-tracked-paths' }
  const staged = git(entry.path, ['ls-files', '--stage', '-z'])
  if (staged.status !== 0) return { state: 'unknown', card, reason: 'index-unreadable' }
  if (staged.stdout.split('\0').some(row => row.startsWith('160000 ')))
    return { state: 'retained', card, reason: 'submodule-content-unverified' }
  // A read-only inventory must never execute repository-supplied Git commands.
  // Git status may call an fsmonitor hook or a configured clean/process filter.
  // Determine configured driver names without reading values into output, and
  // fail closed if tracked attributes use a filter (even from global config).
  const attrs = git(entry.path, ['ls-files', '-z'])
  if (attrs.status !== 0) return { state: 'unknown', card, reason: 'tracked-paths-unreadable' }
  const filters = spawnSync('git', [...safeReadConfig, 'check-attr', '-z', '--stdin', 'filter'], {
    cwd: entry.path, encoding: 'utf8', input: attrs.stdout, env: worktreeGitEnv(),
  })
  if (filters.status !== 0) return { state: 'unknown', card, reason: 'filter-attributes-unreadable' }
  const fields = filters.stdout.split('\0')
  if (fields.slice(0, -1).some((field, i) => i % 3 === 2 && (field !== 'unspecified' && field !== 'unset')))
    return { state: 'retained', card, reason: 'filtered-tracked-content-unverified' }
  const status = git(entry.path, ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'])
  if (status.status !== 0) return { state: 'unknown', card, reason: 'status-unreadable' }
  if (status.stdout) return { state: 'dirty', card, reason: 'tracked-or-untracked-work' }
  // Git non-forced removal deletes ignored files. Directory name and a nearby
  // package manifest cannot prove the contents are disposable; retain everything.
  const ignored = git(entry.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
  if (ignored.status !== 0) return { state: 'unknown', card, reason: 'ignored-paths-unreadable' }
  if (ignored.stdout) return { state: 'dirty', card, reason: 'ignored-work-unverified' }
  return { state: 'retained', card, reason: 'no-authoritative-merge-proof' }
}

export function inventory(main, rawRoot) {
  const canonical = mainCheckout(main)
  const root = resolveWorktreeRoot(canonical, rawRoot)
  const entries = listWorktrees(canonical).map(entry => {
    const info = ownership(canonical, root, entry)
    const bytes = info.state === 'missing' ? 0 : info.card && info.state !== 'unknown' ? bytesAt(entry.path) : null
    return { ...entry, ...info, bytes }
  })
  return { main: canonical, root, entries, estimatedBytes: entries.reduce((sum, row) => sum + (row.bytes ?? 0), 0) }
}

// Exact PR evidence, not "branch is an ancestor" (a squash merge does not retain
// the original commit). Only the merged commit's integration and exact head can
// authorize disposal; anything foreign, stale or unavailable remains untouched.
const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const repositoryIdentity = url => {
  if (typeof url !== 'string') return undefined
  const match = /^(?:[A-Za-z+]+:\/\/(?:[^/@\s]+@)?([^/\s]+)\/|[^@\s]+@([^:\s]+):)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)
  if (!match) return undefined
  return { host: (match[1] ?? match[2]).toLowerCase(), repo: match[3].toLowerCase() }
}
const remoteRepo = (main, push = false) => {
  const r = git(main, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), 'origin'])
  const urls = r.stdout?.trim().split('\n') ?? []
  return r.status === 0 && urls.length === 1 ? repositoryIdentity(urls[0]) : undefined
}
const sameRepo = (a, b) => a !== undefined && b !== undefined && a.host === b.host && a.repo === b.repo
const refusal = reason => ({ ok: false, reason })
export function verifiedRemoteRepository(main, proof) {
  const repo = remoteRepo(main)
  return Boolean(proof && repo && sameRepo(repo, remoteRepo(main, true)) &&
    proof.headRepository?.toLowerCase() === repo.repo && proof.baseRepository?.toLowerCase() === repo.repo &&
    sameRepo(repo, repositoryIdentity(proof.headRepositoryUrl)) && sameRepo(repo, repositoryIdentity(proof.baseRepositoryUrl)))
}
function verifiedIntegration(main, proof, refreshBase) {
  if (!proof || proof.merged !== true || !sha(proof.head) || !sha(proof.mergeCommit) ||
    !isRef(proof.base) || !isRef(proof.branch) || proof.base === proof.branch ||
    !verifiedRemoteRepository(main, proof)) return false
  const remoteBase = `refs/remotes/origin/${proof.base}`
  const integrated = () => git(main, ['merge-base', '--is-ancestor', proof.mergeCommit, remoteBase]).status === 0
  if (!refreshBase) return integrated()
  // A just-merged PR can predate the local tracking ref. Refresh that ref only:
  // no checkout switch, local main update, push or broad prune.
  const fetched = spawnSync('git', ['fetch', '--no-tags', 'origin', `+refs/heads/${proof.base}:${remoteBase}`], {
    cwd: main, encoding: 'utf8', timeout: 30_000,
    env: { ...worktreeGitEnv(), GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes -o ConnectTimeout=10' },
  })
  return fetched.status === 0 && integrated()
}

function processIdle(path) {
  // A failed, unavailable or incomplete process probe is NOT evidence of idleness.
  const probe = spawnSync('lsof', ['-nP', '-t', '+D', path], { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 })
  return probe.status === 1 && !probe.error && !probe.stdout.trim() && !probe.stderr.trim()
}

/** The existing post-merge closure calls this local step; no independent sweeper. */
export function reconcileMergedWorktree({ main, card, proof, refreshBase = false, allowOwnLock = false }) {
  try {
    const canonical = mainCheckout(main)
    if (!isSegment(card)) return refusal('invalid-card-identity')
    const run = runSafety(canonical, card, allowOwnLock)
    if (run) return refusal(run)
    if (!verifiedIntegration(canonical, proof, refreshBase))
      return refusal('authoritative-merge-integration-unverified')
    const root = resolveWorktreeRoot(canonical)
    if (pathState(root) === 'unsafe' || pathState(root) === 'unknown') return refusal('worktree-root-unverified')
    const expected = join(root, card)
    const branchRef = `refs/heads/${proof.branch}`
    const ref = git(canonical, ['rev-parse', '--verify', '--quiet', branchRef])
    const registered = listWorktrees(canonical)
    const held = registered.filter(entry => entry.branch === proof.branch)
    if (!samePath(root, dirname(expected)) || !(proof.branch === `feature/US-${card}` || proof.branch.startsWith(`feature/US-${card}-`)))
      return refusal('card-branch-identity-unverified')
    if (held.length === 0 && ref.status === 1) return { ok: true, removed: false }
    if (ref.status !== 0 || ref.stdout.trim() !== proof.head)
      return refusal('branch-or-local-head-unverified')
    if (held.length === 0) return { ok: true, removed: false }
    if (held.length !== 1 || !samePath(held[0].path, expected) || samePath(held[0].path, canonical) || held[0].locked || held[0].head !== proof.head)
      return refusal('registered-worktree-root-head-or-lock-conflict')
    const entry = held[0]
    const info = ownership(canonical, root, entry, allowOwnLock)
    if (info.state === 'missing') {
      // Git's targeted non-force remove also removes a missing/prunable registration.
      // Never prune an entire repository, or a missing root / unavailable mount.
      if (!entry.prunable || pathState(root) !== 'present') return refusal('missing-directory-not-proven-orphan')
    } else {
      if (info.reason !== 'no-authoritative-merge-proof') return refusal(info.reason)
      if (!processIdle(entry.path)) return refusal('worktree-process-active-or-unverified')
      if (ownership(canonical, root, entry, allowOwnLock).reason !== 'no-authoritative-merge-proof')
        return refusal('worktree-changed-during-inspection')
    }
    if (runSafety(canonical, card, allowOwnLock)) return refusal('run-state-changed-during-inspection')
    const latest = listWorktrees(canonical).find(row => samePath(row.path, entry.path))
    if (!latest || latest.locked || latest.head !== proof.head || latest.branch !== proof.branch ||
      (info.state === 'missing' && pathState(entry.path) !== 'missing'))
      return refusal('registration-changed-during-inspection')
    if (info.state !== 'missing' && (!processIdle(entry.path) ||
      ownership(canonical, root, entry, allowOwnLock).reason !== 'no-authoritative-merge-proof'))
      return refusal('worktree-changed-before-removal')
    const removal = git(canonical, ['worktree', 'remove', '--', entry.path])
    if (removal.status !== 0) return refusal(`git-worktree-remove-refused: ${String(removal.stderr ?? '').trim()}`)
    if (listWorktrees(canonical).some(row => samePath(row.path, entry.path)) || pathState(entry.path) !== 'missing')
      return refusal('worktree-removal-not-confirmed')
    return { ok: true, removed: true, path: entry.path }
  } catch (error) {
    return refusal(`cleanup-unverified: ${String(error?.message ?? error)}`)
  }
}

function deriveBranch({ id, title }) {
  const slug = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .slice(0, 6)
    .join('-')
  return `feature/US-${id}${slug ? `-${slug}` : ''}`
}

const FLAGS = {
  worktree: ['main', 'story', 'branch', 'base', 'worktree-root'],
  'worktree-inspect': ['main', 'story', 'branch', 'base', 'worktree-root'],
  root: ['main', 'worktree-root'],
  inventory: ['main', 'worktree-root'],
  branch: ['id', 'title'],
}

function parseCli(argv) {
  const cmd = argv[0]
  const opts = {}
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`)
    const key = a.slice(2)
    const nextArg = argv[i + 1]
    if (nextArg === undefined || nextArg.startsWith('--')) opts[key] = true
    else {
      opts[key] = nextArg
      i++
    }
  }
  return { cmd, opts }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) try {
  const { cmd, opts } = parseCli(process.argv.slice(2))
  if (!Object.hasOwn(FLAGS, cmd)) throw new Error(`unknown command: ${cmd}`)
  const unknown = Object.keys(opts).filter(key => !FLAGS[cmd].includes(key))
  if (unknown.length) throw new Error(`unknown flag(s) for ${cmd}: ${unknown.join(', ')}`)
  const need = (...keys) => {
    for (const key of keys) if (opts[key] === undefined) throw new Error(`--${key} is required`)
  }
  if (cmd === 'worktree' || cmd === 'worktree-inspect') {
    need('main', 'story', 'branch', 'base')
    worktreeCommand({ ...opts, inspect: cmd === 'worktree-inspect' })
  } else if (cmd === 'inventory') {
    need('main')
    emit(inventory(opts.main, opts['worktree-root']))
  } else if (cmd === 'root') {
    need('main')
    emit({ root: resolveWorktreeRoot(opts.main, opts['worktree-root']) })
  } else {
    need('id')
    must(isSegment(String(opts.id)), 'card-invalid', `--id must be one safe path segment: ${opts.id}`)
    emit({ branch: deriveBranch({ id: opts.id, title: opts.title }) })
  }
} catch (error) {
  if (error instanceof WorktreeHalt) {
    process.stdout.write(JSON.stringify(error.result) + '\n')
    process.exitCode = 1
  } else if (error !== EMITTED) {
    process.stderr.write(JSON.stringify({ error: error.message }) + '\n')
    process.exitCode = 2
  }
}
