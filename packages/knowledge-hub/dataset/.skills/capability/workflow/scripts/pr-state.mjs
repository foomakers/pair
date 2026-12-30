#!/usr/bin/env node
// The deterministic half of the review's Phase 5, run by the FINAL reviewer of the delivery workflow
// (US-479, T-9 fourth round t9d-24; #953): conclude the required `pair-review` check on the exact head it
// verified and synthesize the ONE `pr-state:*` label. Nothing here is judgment — the verdict is the
// reviewer's; this maps it onto the code host exactly as the KB's `pr-state.sh` does
// (`review_check_conclusion`: approved ⇒ success, changes-requested ⇒ failure, anything else ⇒ pending
// and NOTHING is published, so the merge stays blocked) and swaps the label view
// (pr-states.md: exactly one of to-be-reviewed | ready-to-merge | not-approved). Host/base policy,
// CI and distinct authorized approvals are read before deriving the label. Merge stays outside.
//
//   node <skill dir>/scripts/pr-state.mjs conclude --pr <n> --sha <40hex> --verdict approved|changes-requested [--repo owner/name] [--description <text>] [--target-url <url>] [--dir <run/story dir>]
//     → { action: concluded | unchanged, check: { context, sha, state, published, error }, label: { applied, removed, confirmed, error }, advisory }
//     exit 0 when the check landed or the label is confirmed (a refused half is REPORTED, never faked:
//     a token without `repo:status` degrades to advisory, exactly as github-implementation.md says);
//     exit 1 when neither landed; exit 2 on a usage error (a verdict that is not a decision publishes nothing).
//
//   node <skill dir>/scripts/pr-state.mjs register --pr <n> --sha <40hex> [--repo owner/name] [--dir <run/story dir>]
//     The t0 half, run by publish-pr right after the PR exists: publishes the required `pair-review` check as
//     `pending` on the PR HEAD sha and applies `pr-state:to-be-reviewed`, so the merge is blocked from t0.
//     Idempotent: a head that already carries ANY `pair-review` state (pending or concluded) is left alone —
//     never a second status, never a downgrade of a conclusion (a pending head only gets a missing label
//     repaired). A failed status READ writes nothing (reason read-failed, exit 1); an existing check RUN
//     (app identity form) is the producer, so no commit status is added (reason check-run-producer-exists). Same exit codes and degradation as conclude.
//
//   node <skill dir>/scripts/pr-state.mjs synthesize --pr <n> --sha <head> --verdict <verdict> [--repo owner/name] [--gates pass|fail|pending] [--tier <tier>] [--repo-root <checkout>]
//     Read-only: resolve the current state from host facts and trusted-base adoption, never write checks/labels.
//
//   node <skill dir>/scripts/pr-state.mjs find --pr <n> --sha <40hex> [--repo owner/name] [--dir <run/story dir>]
//     Read-only: { check: <pair-review state on that sha or null>, label: <pr-state:* label or null> }.
//
// The host is the bound code-host adapter (US-492, scripts/host/): `--dir <run/story dir>` reuses the
// coordinator's binding there; without it, way-of-working is resolved once for this process. The
// check context and the state-label set are the ADAPTER's (GitHub: `pair-review`, `pr-state:*`).
import { realpathSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bindHosts } from './host/index.mjs'
import { CLASSIFICATION_FAMILIES, runCli } from './host/adapter-kit.mjs'

const SHA_RE = /^[0-9a-f]{40}$/

// quality-model.md §5/§6: `## Tag Projection` in `<repo root>/.pair/adoption/tech/risk-matrix.md`
// declares which classification families get tagged (`Active: risk`, `Active: risk, cost`,
// `Active: none`). Absent file, or file present but without the section, means the same thing:
// nothing is projected (D21) — the caller reports it as `skipped`, never a silent no-op.
export function readTagProjection(repoRoot) {
  const file = join(repoRoot, '.pair', 'adoption', 'tech', 'risk-matrix.md')
  if (!existsSync(file)) return null
  const text = readFileSync(file, 'utf8')
  const section = /^##\s+Tag Projection\s*$([\s\S]*?)(?=^##\s|\s*$(?![\s\S]))/m.exec(text)
  if (!section) return null
  const m = /^Active:\s*(.+)$/m.exec(section[1])
  if (!m) return null
  const list = m[1].split(',').map(s => s.trim()).filter(Boolean)
  return list.length === 1 && list[0] === 'none' ? [] : list
}

// Applies only the active families, via the host's setClassification — the review is the sole
// writer of a PR's classification tags (off-cycle fix for PR #516). `tier` undefined ⇒ this whole
// step is skipped (unchanged behaviour, no `classification` key at all in the caller's output).
// Never a silent `{}`: an unknown/renamed family (quality-model.md §5, e.g. `Active: priority`)
// gets its own `{ skipped: 'unknown-family:<name>' }` entry, and a host that omits the SUPPORT_METHOD
// (allowed by the extension guide) degrades the whole step to `{ skipped: 'unsupported' }` rather
// than throwing — the caller (conclude) has already published the check and the state label by then.
export function classifyPr({ tier, cost, repoRoot, pr, repo, host }) {
  if (tier === undefined) return undefined
  const active = readTagProjection(repoRoot)
  if (active === null) return { skipped: 'no-tag-projection-declared' }
  if (active.length === 0) return { skipped: 'tag-projection-opted-out' }
  const values = { risk: tier, cost }
  const result = {}
  for (const family of active) {
    if (!(family in CLASSIFICATION_FAMILIES)) { result[family] = { skipped: `unknown-family:${family}` }; continue }
    const value = values[family]
    if (value === undefined) { result[family] = { skipped: 'no-value-provided' }; continue }
    try {
      result[family] = host.setClassification({ pr, repo, family, value })
    } catch (e) {
      if (e?.kind === 'not-implemented') return { skipped: 'unsupported' }
      result[family] = { applied: null, removed: [], confirmed: false, error: e?.message ?? String(e) }
    }
  }
  return result
}

// pr-state.sh `review_check_conclusion`, verbatim in semantics.
export const conclusionOf = verdict => (verdict === 'approved' ? 'success' : verdict === 'changes-requested' ? 'failure' : 'pending')
// Both publisher and manual review use the canonical shell synthesis. The
// technical review conclusion is independent of merge eligibility.
const policyAsset = fileURLToPath(new URL('../../../../.pair/knowledge/assets/pr-state.sh', import.meta.url))
export function stateLabelOf(verdict, { gates = 'pending', tier = '', approval = '0', baseSha = '', hostPolicy = 'unknown', repoRoot = process.cwd() } = {}) {
  if (conclusionOf(verdict) === 'pending') return null
  const result = runCli({
    bin: 'bash',
    args: ['-c', 'cd -- "$1" && source "$2" && resolve_pr_state "$3" "$4" "$5" "$6" "$7" "$8"', 'pair-state', repoRoot, policyAsset, gates, verdict, tier, approval, baseSha, hostPolicy],
    label: 'PR state synthesis',
  }).trim()
  if (!['to-be-reviewed', 'ready-to-merge', 'not-approved'].includes(result)) throw new Error('invalid PR state synthesis')
  return 'pr-state:' + result
}

const sameTarget = (a, b) => a?.pr === b?.pr && a?.head === b?.head && a?.base === b?.base && a?.baseSha === b?.baseSha
const tierRank = ['green', 'yellow', 'red']

function effectiveTier(labels, proposed) {
  const risks = labels.filter(label => label.startsWith('risk:')).map(label => label.slice(5))
  if (risks.length !== 1 || !tierRank.includes(risks[0])) return ''
  if (proposed === undefined) return risks[0]
  if (!tierRank.includes(proposed)) return ''
  return tierRank[Math.max(tierRank.indexOf(risks[0]), tierRank.indexOf(proposed))]
}

function explicitApproval(host, target, repo, repoRoot) {
  try {
    const bot = host.workflowReviewIdentity({ repo, trustedBaseSha: target.baseSha, repoRoot })
    const latest = new Map()
    // GitHub returns chronological review records. A later dismissal or
    // change-request overrides an earlier approval by the same actor.
    for (const row of host.workflowReviews({ pr: target.pr, repo })) {
      if (row.head === target.head && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(row.state) && typeof row.login === 'string')
        latest.set(row.login.toLowerCase(), row)
    }
    const login = name => typeof name === 'string' ? name.toLowerCase() : ''
    const permitted = user => ['admin', 'maintain', 'write'].includes(host.readPermission({ user, repo }))
    if ([...latest.values()].some(row => row.state === 'APPROVED' && row.human === true
      && login(row.login) && login(row.login) !== login(target.author) && login(row.login) !== login(bot)
      && permitted(row.login))) return '1'
    // #398 remains a separately verified HUMAN token. Never synthesize one or
    // count a technical review as approval. Only an original, unedited comment.
    if (host.listComments?.({ pr: target.pr, repo }).some(comment =>
      comment.authorIsUser === true && !comment.performedViaApp
      && login(comment.authorLogin) === login(target.author)
      && login(comment.authorLogin) !== login(bot)
      && typeof comment.createdAt === 'string' && comment.createdAt === comment.updatedAt
      && permitted(comment.authorLogin)
      && host.workflowApprovalToken?.({ repo, head: target.head, author: target.author, comment }))) return '1'
    return '0'
  } catch { return '0' }
}

/** Read host facts on this exact head. Unsupported or unreadable policy
 * is strict, not a waiver. Recheck head/base before the caller writes. */
export function synthesize({ pr, sha, verdict, repo, tier, gateSignal, repoRoot = process.cwd(), host }) {
  if (conclusionOf(verdict) === 'pending') throw new Error('review verdict is not a decision')
  const read = () => {
    try { return host.workflowPrDetails?.({ pr, repo }) }
    catch (error) {
      // Guarded adapters expose a typed unsupported method, not necessarily
      // undefined. Never turn ordinary read/authorization failures into this
      // safe fallback: only exact-head technical publication is available.
      if (error?.kind === 'not-implemented') return undefined
      throw error
    }
  }
  const target = read()
  if (!target) {
    // Older/other hosts can publish a technical review on the exact head,
    // but cannot claim merge readiness without the full trusted facts.
    if (host.prHead?.({ pr, repo }) !== sha) throw new Error('PR head unreadable or moved')
    return { label: stateLabelOf(verdict, { repoRoot }), assertCurrent: () => {
      if (host.prHead({ pr, repo }) !== sha) throw new Error('PR head moved')
    } }
  }
  if (target.pr !== pr || target.head !== sha || !SHA_RE.test(target.baseSha ?? '') || !target.base)
    throw new Error('PR head or base unreadable or moved')

  let gates = 'pending', hostPolicy = 'unknown', risk = ''
  try {
    gates = host.workflowCi({ sha, base: target.base, repo }) === 'green' && (gateSignal === undefined || gateSignal === 'pass') ? 'pass' : 'pending'
  } catch {}
  try {
    risk = effectiveTier(host.readLabels({ pr, repo }), tier)
  } catch {}
  try {
    const policy = host.workflowReviewPolicy({ pr, expectedHead: sha, repo })
    if (sameTarget(target, policy) && policy.policy === 'unprotected') hostPolicy = policy.policy
  } catch {}
  const approval = explicitApproval(host, target, repo, repoRoot)
  const assertCurrent = () => {
    if (!sameTarget(target, read())) throw new Error('PR head or base moved')
  }
  assertCurrent()
  const label = stateLabelOf(verdict, { gates, tier: risk, approval, baseSha: target.baseSha, hostPolicy, repoRoot })
  return { label, assertCurrent }
}

const codeHost = dir => bindHosts({ dir }).code

export function readCheck({ pr, sha, repo, dir }) {
  return codeHost(dir).readCheck({ pr, sha, repo })
}
export function readLabels({ pr, repo, dir }) {
  return codeHost(dir).readLabels({ pr, repo })
}
export function publishCheck({ pr, sha, repo, state, description, targetUrl, dir }) {
  return codeHost(dir).concludeCheck({ pr, sha, repo, state, description, targetUrl })
}
export function applyStateLabel({ pr, repo, label, dir }) {
  return codeHost(dir).setPrState({ pr, repo, label })
}

export function conclude({ pr, sha, verdict, repo, description, targetUrl, dir, tier, cost, repoRoot = process.cwd(), host = codeHost(dir) }) {
  const state = conclusionOf(verdict)
  const { label, assertCurrent } = synthesize({ pr, sha, verdict, repo, tier, repoRoot, host })
  if (state === 'pending' || !label) throw new Error(`verdict ${JSON.stringify(verdict)} is not a decision — nothing is published, the pending check keeps the merge blocked`)
  const STATE_LABELS = host.stateLabels
  // idempotent: the head already carries this conclusion and the PR this exact label
  let already = false
  try {
    already = host.readCheck({ pr, sha, repo }) === state && (() => { const ls = host.readLabels({ pr, repo }); return ls.includes(label) && !ls.some(l => STATE_LABELS.includes(l) && l !== label) })()
  } catch {}
  let out
  if (already) {
    out = { action: 'unchanged', check: { context: host.checkContext, sha, state, published: true, error: null }, label: { applied: label, removed: [], confirmed: true, error: null }, advisory: false }
  } else {
    assertCurrent()
    const check = host.concludeCheck({ pr, sha, repo, state, description, targetUrl })
    assertCurrent()
    const labelOut = host.setPrState({ pr, repo, label })
    out = { action: 'concluded', check, label: labelOut, advisory: !check.published }
  }
  // Classification runs LAST (off-cycle fix for PR #516, finding 1): the check and the state label
  // are always published first, so a host that can't classify (missing SUPPORT_METHOD, an unknown
  // family) never blocks the review's required output.
  const classification = classifyPr({ tier, cost, repoRoot, pr, repo, host })
  return classification === undefined ? out : { ...out, classification }
}

export function register({ pr, sha, repo, description, dir, host = codeHost(dir) }) {
  const label = 'pr-state:to-be-reviewed'
  const unchanged = (state, extra = {}) => ({ action: 'unchanged', check: { context: host.checkContext, sha, state, published: true, error: null }, label: { applied: null, removed: [], confirmed: true, error: null }, advisory: false, ...extra })
  // A failed READ is not "no status": writing pending over a possibly-concluded head would un-conclude it.
  const readFailed = e => ({ action: 'unchanged', reason: 'read-failed', check: { context: host.checkContext, sha, state: null, published: false, error: e?.message ?? String(e) }, label: { applied: null, removed: [], confirmed: false, error: null }, advisory: true })
  const readStatus = () => host.readCheck({ pr, sha, repo })
  let existing
  try { existing = readStatus() } catch (e) { return readFailed(e) }
  if (existing) {
    // pending head: repair a missing to-be-reviewed label (idempotent); a concluded head is never touched
    if (existing !== 'pending') return unchanged(existing)
    let labels
    try { labels = host.readLabels({ pr, repo }) } catch (e) { return readFailed(e) }
    if (labels.includes(label)) return unchanged(existing)
    return unchanged(existing, { label: host.setPrState({ pr, repo, label }) })
  }
  // `Review identity: app` publishes a CHECK RUN: a commit status here would be a second producer of one context.
  try {
    const run = host.readCheckRun({ pr, sha, repo, context: host.checkContext })
    if (run) return unchanged(run, { reason: 'check-run-producer-exists' })
  } catch (e) {
    if (e?.kind !== 'not-implemented') return readFailed(e)
  }
  // re-read right before the write: narrows the window in which a concurrent conclude could be overwritten
  try { existing = readStatus() } catch (e) { return readFailed(e) }
  if (existing) return unchanged(existing)
  const check = host.concludeCheck({ pr, sha, repo, state: 'pending', description: description ?? 'pair review pending' })
  const labelOut = host.setPrState({ pr, repo, label })
  return { action: 'registered', check, label: labelOut, advisory: !check.published }
}

function parseCli(argv) {
  const [cmd, ...rest] = argv
  const opts = {}
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i]
    if (!k?.startsWith('--') || rest[i + 1] === undefined) throw new Error(`bad argument: ${k}`)
    opts[k.slice(2)] = rest[i + 1]
  }
  return { cmd, opts }
}
// Entry-point guard by REAL path (see pr-comment.mjs): compare realpaths, never strings.
const isMain = () => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}
if (isMain()) {
  try {
    const { cmd, opts } = parseCli(process.argv.slice(2))
    // t9d-19 (DT-32): the flag set is closed per command — an unknown flag is refused, never ignored.
    const FLAGS = { synthesize: ['pr', 'sha', 'verdict', 'repo', 'dir', 'tier', 'gates', 'repo-root'], conclude: ['pr', 'sha', 'verdict', 'repo', 'description', 'target-url', 'dir', 'tier', 'cost', 'repo-root'], find: ['pr', 'sha', 'repo', 'dir'], register: ['pr', 'sha', 'repo', 'dir', 'description'] }
    if (FLAGS[cmd]) {
      const unknown = Object.keys(opts).filter(k => !FLAGS[cmd].includes(k))
      if (unknown.length) throw new Error(`unknown flag(s) for ${cmd}: ${unknown.map(k => `--${k}`).join(', ')}`)
    }
    for (const k of ['pr', 'sha']) if (!opts[k]) throw new Error(`--${k} is required`)
    if (!/^\d+$/.test(String(opts.pr))) throw new Error(`--pr must be a number, got ${JSON.stringify(opts.pr)}`)
    if (!SHA_RE.test(String(opts.sha))) throw new Error(`--sha must be a lower-case 40-hex commit, got ${JSON.stringify(opts.sha)}`)
    if (opts.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(opts.repo)) throw new Error(`--repo must be owner/name, got ${JSON.stringify(opts.repo)}`)
    if (cmd === 'synthesize') {
      if (!opts.verdict || !['approved', 'changes-requested'].includes(opts.verdict)) throw new Error('--verdict approved|changes-requested is required')
      if (opts.gates !== undefined && !['pass', 'fail', 'pending'].includes(opts.gates)) throw new Error('--gates pass|fail|pending expected')
      const { label } = synthesize({ pr: Number(opts.pr), sha: opts.sha, verdict: opts.verdict, repo: opts.repo, tier: opts.tier, gateSignal: opts.gates, repoRoot: opts['repo-root'], host: codeHost(opts.dir) })
      process.stdout.write(JSON.stringify({ state: label.slice('pr-state:'.length), label }) + '\n')
      process.exit(0)
    } else if (cmd === 'register') {
      const out = register({ pr: opts.pr, sha: opts.sha, repo: opts.repo, description: opts.description, dir: opts.dir })
      process.stdout.write(JSON.stringify(out) + '\n')
      process.exit(out.check.published || out.label.confirmed ? 0 : 1)
    } else if (cmd === 'conclude') {
      if (!opts.verdict) throw new Error('--verdict approved|changes-requested is required')
      if (opts.tier !== undefined && !CLASSIFICATION_FAMILIES.risk.includes(opts.tier)) throw new Error(`--tier must be one of ${CLASSIFICATION_FAMILIES.risk.join(' | ')}, got ${JSON.stringify(opts.tier)}`)
      if (opts.cost !== undefined && !CLASSIFICATION_FAMILIES.cost.includes(opts.cost)) throw new Error(`--cost must be one of ${CLASSIFICATION_FAMILIES.cost.join(' | ')}, got ${JSON.stringify(opts.cost)}`)
      const out = conclude({ pr: Number(opts.pr), sha: opts.sha, verdict: opts.verdict, repo: opts.repo, description: opts.description, targetUrl: opts['target-url'], dir: opts.dir, tier: opts.tier, cost: opts.cost, repoRoot: opts['repo-root'] })
      process.stdout.write(JSON.stringify(out) + '\n')
      // A required classification write that failed (declared active in the Tag Projection, attempted,
      // `confirmed: false`) fails `conclude` even though the check/label already landed — the tag is a
      // required output when the projection declares it (off-cycle fix for PR #516, finding 3).
      const classificationFailed = !!out.classification && !out.classification.skipped && Object.values(out.classification).some(v => v && v.confirmed === false)
      process.exit((out.check.published || out.label.confirmed) && !classificationFailed ? 0 : 1)
    } else if (cmd === 'find') {
      let check = null
      let label = null
      const host = codeHost(opts.dir)
      try {
        check = host.readCheck({ pr: opts.pr, sha: opts.sha, repo: opts.repo })
      } catch {}
      try {
        label = host.readLabels({ pr: opts.pr, repo: opts.repo }).find(l => host.stateLabels.includes(l)) ?? null
      } catch {}
      process.stdout.write(JSON.stringify({ check, label }) + '\n')
      process.exit(0)
    } else throw new Error(`unknown command: ${cmd} (expected register | conclude | find | synthesize)`)
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e.message }) + '\n')
    process.exit(2)
  }
}
