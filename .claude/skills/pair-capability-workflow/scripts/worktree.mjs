#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'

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
function fail(halt, detail, extra = {}) {
  // A HALT is typed and fail-closed: a non-zero exit AND a machine-readable `halt`, so neither the
  // skill's prose nor a script consumer can mistake it for a degraded success.
  emit({ halt, detail, ...extra }, 1)
}

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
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
function configuredRoot(main) {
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
  return config?.worktreeRoot
}
function resolveWorktreeRoot(main, rawRoot) {
  const canonicalMain = mainCheckout(main)
  const declared = rawRoot === undefined ? configuredRoot(canonicalMain) : rawRoot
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
        ...process.env,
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

function listWorktrees(main) {
  const out = gitOk(main, ['worktree', 'list', '--porcelain'])
  const entries = []
  let cur = null
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: null, detached: false }
      entries.push(cur)
    } else if (cur && line.startsWith('branch '))
      cur.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '')
    else if (cur && line === 'detached') cur.detached = true
  }
  return entries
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

try {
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
  } else if (cmd === 'root') {
    need('main')
    emit({ root: resolveWorktreeRoot(opts.main, opts['worktree-root']) })
  } else {
    need('id')
    must(isSegment(String(opts.id)), 'card-invalid', `--id must be one safe path segment: ${opts.id}`)
    emit({ branch: deriveBranch({ id: opts.id, title: opts.title }) })
  }
} catch (error) {
  if (error !== EMITTED) {
    process.stderr.write(JSON.stringify({ error: error.message }) + '\n')
    process.exitCode = 2
  }
}
