#!/usr/bin/env bash
OFFLINE_SAFE=true
#
# PR state flow (gate ≠ review) + pair review as a required check — verification
# scenario (story #234).
#
# Exercises the shipped, provider-agnostic synthesis evaluator end-to-end and audits
# the flow surfaces for the non-negotiable properties:
#   1. gate FIRST: a non-green gate never yields a merge-enabling state (AC2, R5.4),
#   2. synthesis: green gates + approved review ⇒ ready-to-merge; changes-requested
#      ⇒ not-approved (AC3),
#   3. 🔴 needs an explicit HUMAN approval on top (AC4, D10), untagged ⇒ 🔴 fail-safe,
#   4. the pair review is a REQUIRED check — a pending/missing verdict blocks the
#      merge (AC5, R5.7), and
#   5. the flow reads TAGS only — no classification criteria (D18), grep-verifiable.
#
# Per the gate-tooling ADL (2026-07-13) this shell/doc surface is verified with a
# smoke test, not a vitest unit test.
source "$(dirname "$0")/../lib/utils.sh"
ensure_tmp_dir

TEST_NAME="PR State Flow (gate != review)"
echo "=== Running $TEST_NAME ==="

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/../../.." && pwd)}"
DATASET="$REPO_ROOT/packages/knowledge-hub/dataset"
EVALUATOR="$DATASET/.pair/knowledge/assets/pr-state.sh"
TIER_RESOLVER="$DATASET/.pair/knowledge/assets/tier-resolve.sh"
GUIDELINE="$DATASET/.pair/knowledge/guidelines/collaboration/project-management-tool/pr-states.md"
GITHUB_GUIDE="$DATASET/.pair/knowledge/guidelines/collaboration/project-management-tool/github-implementation.md"
PUBLISH_PR="$DATASET/.skills/capability/publish-pr/SKILL.md"
REVIEW="$DATASET/.skills/process/review/SKILL.md"
MERGE_CASCADE="$DATASET/.skills/process/review/merge-and-cascade.md"
SETUP_GATES="$DATASET/.skills/capability/setup-gates/SKILL.md"
IMPLEMENT="$DATASET/.skills/process/implement/SKILL.md"
QUALITY_MODEL="$DATASET/.pair/knowledge/guidelines/quality-assurance/quality-model.md"
ADR="$REPO_ROOT/.pair/adoption/tech/adr/adr-018-pr-state-flow-required-checks.md"

FAILED=0
check() { # check <description> <expected> <actual>
  if [ "$2" = "$3" ]; then log_succ "$1 => $3"; else log_fail "$1: expected '$2' got '$3'"; FAILED=1; fi
}
audit() { # audit <description> <file> <pattern...>
  local desc="$1" file="$2"
  shift 2
  local pat
  for pat in "$@"; do
    if ! grep -q "$pat" "$file"; then
      log_fail "$desc — missing '$pat' in $(basename "$file")"
      FAILED=1
      return
    fi
  done
  log_succ "$desc"
}
section_between() { # section_between <file> <start-marker> <end-marker> — body from start to end (exclusive)
  awk -v s="$2" -v e="$3" '
    !inside && index($0, s) == 1 { inside = 1 }
    inside && index($0, e) == 1 && index($0, s) != 1 { exit }
    inside { print }
  ' "$1"
}

for f in "$EVALUATOR" "$TIER_RESOLVER" "$GUIDELINE" "$GITHUB_GUIDE" "$PUBLISH_PR" "$REVIEW" \
  "$MERGE_CASCADE" "$SETUP_GATES" "$IMPLEMENT" "$QUALITY_MODEL" "$ADR"; do
  assert_file "$f" || exit 1
done

# shellcheck source=/dev/null
source "$TIER_RESOLVER"
# shellcheck source=/dev/null
source "$EVALUATOR"

# --- AC3: the happy paths (green gates + approved review) ---
check "🟢 gates green + approved"        ready-to-merge "$(resolve_pr_state pass approved green 0 2>/dev/null)"
check "🟡 gates green + approved"        ready-to-merge "$(resolve_pr_state pass approved yellow 0 2>/dev/null)"
check "retired tech-debt token is not approving (fail-safe)" to-be-reviewed "$(resolve_pr_state pass tech-debt yellow 0 2>/dev/null)"

# --- AC3: a changes-requested verdict routes to a human ---
check "changes-requested"               not-approved "$(resolve_pr_state pass changes-requested green 0 2>/dev/null)"
check "changes-requested + red gate"    not-approved "$(resolve_pr_state fail changes-requested green 0 2>/dev/null)"

# --- AC2: the gate is the FIRST filter — judgment never unlocks a red gate (R5.4) ---
check "red gate + approved review"      to-be-reviewed "$(resolve_pr_state fail approved green 1 2>/dev/null)"
check "pending gate + approved review"  to-be-reviewed "$(resolve_pr_state pending approved green 1 2>/dev/null)"
check "unknown gate signal (fail-safe)" to-be-reviewed "$(resolve_pr_state '' approved green 1 2>/dev/null)"
if resolve_pr_state fail approved green 1 2>&1 >/dev/null | grep -q 'first filter'; then
  log_succ "red gate warns that the gate is the first filter"
else
  log_fail "red gate did not warn (gate-first invariant not surfaced)"; FAILED=1
fi

# --- AC5: a review that never produced a decision blocks the merge (R5.7) ---
check "review pending"                  to-be-reviewed "$(resolve_pr_state pass pending green 0 2>/dev/null)"
check "review missing"                  to-be-reviewed "$(resolve_pr_state pass missing green 0 2>/dev/null)"
check "review crashed/errored"          to-be-reviewed "$(resolve_pr_state pass error green 0 2>/dev/null)"

# --- AC4: 🔴 additionally requires an explicit human approval (D10) ---
check "🔴 approved, no human approval"  to-be-reviewed "$(resolve_pr_state pass approved red 0 2>/dev/null)"
check "🔴 approved + human approval"    ready-to-merge "$(resolve_pr_state pass approved red 1 2>/dev/null)"

# #953 — explicit waiver is adopted on the trusted base, never in the reviewed PR.
# Disposable real Git fixture. Missing host evidence and unknown policy stay strict.
policy_repo="$(mktemp -d)"
(
  cd "$policy_repo" || exit 1
  git init -q
  git config user.name 'Pair fixture'
  git config user.email 'pair-fixture@example.invalid'
  mkdir -p .pair/adoption/tech
  printf '%s\n' '- **Review enforcement**: `disabled` (fixture)' > .pair/adoption/tech/way-of-working.md
  printf '%s\n' '## Overrides' '- tier.red.explicit-approval: false — fixture' > .pair/adoption/tech/risk-matrix.md
  git add .pair && git commit -qm 'adopted waiver'
  waived_base="$(git rev-parse HEAD)"
  printf '%s\n' '## Overrides' '- tier.red.explicit-approval: true' > .pair/adoption/tech/risk-matrix.md
  git add .pair && git commit -qm 'strict policy'
  strict_base="$(git rev-parse HEAD)"
  # Proposed working-tree content is deliberately opposite to the base.
  printf '%s\n' '## Overrides' '- tier.red.explicit-approval: false' > .pair/adoption/tech/risk-matrix.md
  test "$(resolve_pr_state pass approved red 0 "$waived_base" unprotected 2>/dev/null)" = ready-to-merge &&
  test "$(resolve_pr_state pass approved red 0 "$strict_base" unprotected 2>/dev/null)" = to-be-reviewed &&
  test "$(resolve_pr_state pass approved red 0 "$waived_base" protected 2>/dev/null)" = to-be-reviewed &&
  test "$(resolve_pr_state pass approved red 0 "$waived_base" unknown 2>/dev/null)" = to-be-reviewed &&
  test "$(resolve_pr_state fail approved red 0 "$waived_base" unprotected 2>/dev/null)" = to-be-reviewed &&
  test "$(resolve_pr_state pass approved '' 0 "$waived_base" unprotected 2>/dev/null)" = to-be-reviewed &&
  test "$(resolve_pr_state pass approved red 0 HEAD unprotected 2>/dev/null)" = to-be-reviewed
)
policy_result=$?
rm -rf "$policy_repo"
check "trusted base policy waiver and strict controls" 0 "$policy_result"
# A real transition: the SAME PR, gates green and review approved throughout, with the
# tier driven by the label set through resolve_tier — 🟡 clears, the raise to 🔴 re-blocks.
LABELS_BEFORE="risk:yellow user story"
LABELS_AFTER="risk:red user story" # raise-only (D17): the yellow label is replaced
STATE_BEFORE="$(resolve_pr_state pass approved "$(resolve_tier "$LABELS_BEFORE" 2>/dev/null)" 0 2>/dev/null)"
STATE_AFTER="$(resolve_pr_state pass approved "$(resolve_tier "$LABELS_AFTER" 2>/dev/null)" 0 2>/dev/null)"
check "🟡 label set clears the merge"   ready-to-merge "$STATE_BEFORE"
check "🟡→🔴 raise re-blocks it"        to-be-reviewed "$STATE_AFTER"
check "the raise actually transitioned" "ready-to-merge->to-be-reviewed" "$STATE_BEFORE->$STATE_AFTER"

# --- Fail-safe: untagged / malformed tier is treated as 🔴 ---
check "untagged tier (fail-safe red)"   to-be-reviewed "$(resolve_pr_state pass approved '' 0 2>/dev/null)"
check "malformed tier (fail-safe red)"  to-be-reviewed "$(resolve_pr_state pass approved banana 0 2>/dev/null)"
check "untagged + human approval"       ready-to-merge "$(resolve_pr_state pass approved '' 1 2>/dev/null)"
if resolve_pr_state pass approved '' 0 2>&1 >/dev/null | grep -q 'fail-safe'; then
  log_succ "untagged tier emits the fail-safe warning"
else
  log_fail "untagged tier did not warn"; FAILED=1
fi

# --- Per-tier requirement lookup (the quality-model §4 row, projected) ---
if explicit_approval_required red 2>/dev/null; then log_succ "🔴 requires explicit approval"; else log_fail "🔴 did not require explicit approval"; FAILED=1; fi
if explicit_approval_required green 2>/dev/null; then log_fail "🟢 wrongly requires explicit approval"; FAILED=1; else log_succ "🟢 does not require explicit approval"; fi
if explicit_approval_required yellow 2>/dev/null; then log_fail "🟡 wrongly requires explicit approval"; FAILED=1; else log_succ "🟡 does not require explicit approval"; fi
if explicit_approval_required '' 2>/dev/null; then log_succ "untagged requires explicit approval (fail-safe)"; else log_fail "untagged did not require explicit approval"; FAILED=1; fi

# --- merge_allowed: only ready-to-merge passes, never a silent pass ---
if merge_allowed ready-to-merge 2>/dev/null; then log_succ "ready-to-merge allows the merge"; else log_fail "ready-to-merge was blocked"; FAILED=1; fi
for state in to-be-reviewed not-approved '' garbage; do
  if merge_allowed "$state" 2>/dev/null; then
    log_fail "state '${state:-<empty>}' allowed a merge (silent pass)"; FAILED=1
  else
    log_succ "state '${state:-<empty>}' blocks the merge"
  fi
done

# --- The required `pair-review` check conclusion mapping (AC5) ---
check "approved => success"             success "$(review_check_conclusion approved 2>/dev/null)"
check "retired tech-debt token => pending (fail-safe)" pending "$(review_check_conclusion tech-debt 2>/dev/null)"
check "changes-requested => failure"    failure "$(review_check_conclusion changes-requested 2>/dev/null)"
check "no decision => pending"          pending "$(review_check_conclusion '' 2>/dev/null)"
check "crashed => pending"              pending "$(review_check_conclusion crashed 2>/dev/null)"

# --- Tags-only composition: PR labels -> tier -> state (no criteria anywhere) ---
PR_LABELS="risk:red user story"
check "labels->tier->state (🔴, no approval)" to-be-reviewed \
  "$(resolve_pr_state pass approved "$(resolve_tier "$PR_LABELS" 2>/dev/null)" 0 2>/dev/null)"
PR_LABELS="risk:green"
check "labels->tier->state (🟢)"             ready-to-merge \
  "$(resolve_pr_state pass approved "$(resolve_tier "$PR_LABELS" 2>/dev/null)" 0 2>/dev/null)"
PR_LABELS=""
check "labels->tier->state (untagged ⇒ 🔴)"  to-be-reviewed \
  "$(resolve_pr_state pass approved "$(resolve_tier "$PR_LABELS" 2>/dev/null)" 0 2>/dev/null)"

# --- D18 grep audit: neither the evaluator nor the guideline's code blocks carry
# classification criteria. The flow decides nothing about risk — it reads the tag.
CRITERIA='\b(schema|migration|git diff|--numstat|lines?[ -]changed|loc\b|files?[ -]changed)\b'
if grep -Eiq "$CRITERIA" "$EVALUATOR"; then
  log_fail "evaluator leaks classification criteria"; grep -Ein "$CRITERIA" "$EVALUATOR"; FAILED=1
else
  log_succ "evaluator contains no classification criteria"
fi
# fenced code blocks only (prose legitimately names the invariant)
for doc in "$GUIDELINE" "$GITHUB_GUIDE"; do
  CODE="$(awk '/^```/{infb=!infb; next} infb' "$doc")"
  if printf '%s\n' "$CODE" | grep -Eiq "$CRITERIA"; then
    log_fail "$(basename "$doc") code blocks leak classification criteria"
    printf '%s\n' "$CODE" | grep -Ein "$CRITERIA"; FAILED=1
  else
    log_succ "$(basename "$doc") code blocks contain no classification criteria"
  fi
done

# --- Doc/skill wiring audits (the flow is only real if the skills compose it) ---
audit "pr-states.md defines the three states + the gate≠review split" "$GUIDELINE" \
  'to-be-reviewed' 'ready-to-merge' 'not-approved' 'zero judgment' 'zero mechanical' 'R5.4' 'R5.7' 'D10' 'D18'
audit "publish-pr registers pair-review pending + dispatches a clean-context review" "$PUBLISH_PR" \
  'pair-review' 'pr-state:to-be-reviewed' 'subagent' 'pr-states.md'
audit "review publishes the check + synthesizes the state via the shipped evaluator" "$REVIEW" \
  'pr-state.sh' 'resolve_pr_state' 'review_check_conclusion' 'pr-state:ready-to-merge' 'quality-model.md'
audit "merge is gated on ready-to-merge (HALT otherwise)" "$MERGE_CASCADE" \
  'merge_allowed' 'ready-to-merge' 'HALT'
audit "setup-gates wires both pair required checks + degraded mode" "$SETUP_GATES" \
  'pair-review' 'pair-explicit-approval' 'DEGRADED'
audit "github guide carries the status + branch-protection recipe" "$GITHUB_GUIDE" \
  'pair-review' 'pair-explicit-approval' 'required_status_checks' 'dismiss_stale_reviews' \
  'statuses/\$HEAD_SHA' 'human_approval_jq_filter' 'gh label create "pr-state:' \
  'required_approving_review_count": 0'
# The authorization predicate itself lives in ONE place — the shipped evaluator —
# and the job/test read it from there (round 3), so it cannot drift.
audit "the approval predicate ships in the evaluator, not as doc prose" "$EVALUATOR" \
  'human_approval_jq_filter' 'user.type=="User"' 'commit_id==env.HEAD_SHA' \
  'user.login!=env.PR_AUTHOR'

# The publication command must be runnable with the ORDINARY token the skills hold:
# POST /check-runs is GitHub-App-only (403), so no command may call it, and the
# non-existent `author.is_bot` field must not be filtered on anywhere.
if grep -q 'repos/\$OWNER/\$REPO/check-runs' "$GITHUB_GUIDE"; then
  log_fail "github guide still publishes via the App-only check-runs API"; FAILED=1
else
  log_succ "github guide publishes pair-review via the commit-statuses API"
fi
if grep -q 'is_bot' "$GITHUB_GUIDE"; then
  log_fail "github guide still filters on the non-existent author.is_bot field"; FAILED=1
else
  log_succ "github guide does not rely on a non-existent is_bot field"
fi

# --- The `pair-explicit-approval` job must read the tag only and demand a HUMAN
# approval on the CURRENT head (a bot/self approval can never satisfy 🔴). ---
if grep -q 'resolve_tier' "$GITHUB_GUIDE" && grep -q 'explicit_approval_required' "$GITHUB_GUIDE" \
  && grep -q 'HEAD_SHA' "$GITHUB_GUIDE"; then
  log_succ "explicit-approval job resolves the tag and pins the approval to the current head"
else
  log_fail "explicit-approval job lost the tag resolution / head pinning"; FAILED=1
fi

# --- Round 2: the approval job is an AUTHORIZATION control, so its code must come
# from the base ref and its verdict must land on the commit protection reads. ---
audit "approval job runs from a trusted ref + posts a head-pinned status" "$GITHUB_GUIDE" \
  'pull_request_target:' 'ref: \${{ github.event.pull_request.base.sha' \
  'persist-credentials: false' 'statuses: write' 'cancel-in-progress:' \
  "statuses/\\\$HEAD_SHA" "context='pair-explicit-approval'"
if grep -Eq '^  pull_request:[[:space:]]*$' "$GITHUB_GUIDE"; then
  log_fail "approval job trigger fell back to plain pull_request (PR ships its own gate)"; FAILED=1
else
  log_succ "no plain pull_request trigger on the authorization job"
fi
if grep -q 'ref: ${{ github.event.pull_request.head.sha }}' "$GITHUB_GUIDE"; then
  log_fail "a checkout is pinned to the PR head (tamperable authorization control)"; FAILED=1
else
  log_succ "no checkout is pinned to the PR head"
fi
# The copy-pasteable payload must not walk into the enforce_admins trap, and the
# approval query must paginate (an approval on page 2 is not zero approvals).
if grep -q '"enforce_admins": true' "$GITHUB_GUIDE"; then
  log_fail "branch-protection payload ships enforce_admins: true (no escape hatch)"; FAILED=1
else
  log_succ "branch-protection payload ships enforce_admins: false"
fi
if grep -q 'reviews?per_page=100' "$GITHUB_GUIDE"; then
  log_fail "approval query is capped at one page (an approval on page 2 reads as zero)"; FAILED=1
else
  log_succ "approval query is not capped at a single page"
fi
if grep -q -- '--paginate' "$GITHUB_GUIDE"; then
  log_succ "approval query paginates the reviews stream"
else
  log_fail "approval query lost --paginate"; FAILED=1
fi
# One variable convention: no snippet may mix `repos/$OWNER/$REPO` with `repos/$REPO`.
if grep -q 'repos/\$OWNER/\$REPO' "$GITHUB_GUIDE"; then
  log_fail "guide mixes repos/\$OWNER/\$REPO with repos/\$REPO (404 for a copy-paster)"; FAILED=1
else
  log_succ "guide uses one repository-variable form"
fi

# --- Round 2: the review dispatch must be executable (no nested delegation) and
# must never merge; pr-states must not restate quality-model thresholds. ---
audit "publish-pr hands the dispatch to the caller instead of nesting" "$PUBLISH_PR" \
  'review-dispatch-required' 'NEVER run Phase 6'
if section_between "$IMPLEMENT" '### Step 3.3:' '## Phase 4:' | grep -q 'review-dispatch-required' &&
   section_between "$IMPLEMENT" '### Step 3.3:' '## Phase 4:' | grep -q 'NEVER merge' &&
   grep -F '$boundary=published-pr` (top-level or nested)' "$PUBLISH_PR" | grep -q 'review-dispatch-required'; then
  log_succ "publisher returns the dispatch signal to the top-level implementation session"
else
  log_fail "published-pr handoff must carry review-dispatch-required and bound the caller's review"
  FAILED=1
fi
# #801 AC2/AC4 (PR815-05): a publisher's submitted claim needs host evidence.
if ! section_between "$IMPLEMENT" '### Step 3.3:' '## Phase 4:' | grep -q 'submitted_review_jq_filter'; then
  log_fail "standalone implementation must verify a submitted review on the published head"
  FAILED=1
fi
audit "review defines the non-interactive (dispatched) contract" "$REVIEW" \
  'dispatched' 'non-interactive'
for pat in '1 working day' '2 working days' 'extended checklist'; do
  if grep -q "$pat" "$GUIDELINE"; then
    log_fail "pr-states.md restates a quality-model threshold ('$pat')"; FAILED=1
  else
    log_succ "pr-states.md does not restate '$pat'"
  fi
done
audit "quality-model defines what 'extended' checklist depth means" "$QUALITY_MODEL" \
  'Checklist depth' 'no section skipped'
audit "ADR-018 records the trusted-ref decision and the reviewer-identity question" "$ADR" \
  'Trusted ref' 'reviewer identity' 'Head-pinned verdict' 'throwaway repository'

# --- The 🔴 approval filter, executed against a COMMITTED payload fixture ------
# The approval query is the one piece of the recipe that decides authorization, so
# it is asserted deterministically — offline, in CI, with no dependency on any
# third-party pull request staying reachable. The fixture is a real REST
# `pulls/{n}/reviews` payload (captured 2026-07-30) extended with a Bot review and
# a stale approval on another commit, so the filter has something to reject.
FIXTURE="$REPO_ROOT/scripts/smoke-tests/fixtures/github-pr-reviews.json"
assert_file "$FIXTURE" || exit 1
audit "fixture carries the fields the documented filter reads" "$FIXTURE" \
  '"commit_id"' '"state"' '"type"' '"login"'
if command -v jq >/dev/null 2>&1; then
  # NOT a transliteration (round 3): the predicate under test is the *shipped*
  # `human_approval_jq_filter` from pr-state.sh — the same string the workflow feeds
  # to `gh api --jq` — sourced above and pushed through the same
  # `jq … | grep -c .` pipeline the job uses. Drift between recipe and test is
  # therefore impossible rather than merely unlikely.
  FILTER="$(human_approval_jq_filter)"
  HEAD='cc1fba122f0c912ba01288fe90ab2632e7e41057'
  count_approvals() { # count_approvals <head-sha> <pr-author>
    HEAD_SHA="$1" PR_AUTHOR="$2" jq -r "$FILTER" "$FIXTURE" | grep -c . || true
  }
  check "filter counts the human non-author approval on the head" 1 \
    "$(count_approvals "$HEAD" pr-author)"
  check "filter rejects a stale approval on another commit" 0 \
    "$(count_approvals 1111111111111111111111111111111111111111 pr-author)"
  check "filter rejects the author's own approval" 0 \
    "$(count_approvals 0000000000000000000000000000000000000000 pr-author)"
  # With the only human-on-head review authored by the PR author, the Bot approval
  # on the same head commit is all that is left — and it must not count.
  check "filter rejects a Bot approval on the head" 0 \
    "$(count_approvals "$HEAD" sergiou87)"

  if SUBMITTED_FILTER="$(submitted_review_jq_filter)"; then
    COMMENTED_REVIEW="$(jq -c '[.[0] | .state = "COMMENTED"]' "$FIXTURE")"
    check "submitted comment on the published head confirms review" 4796154484 \
      "$(HEAD_SHA="$HEAD" jq -r "$SUBMITTED_FILTER" <<< "$COMMENTED_REVIEW")"
    check "submitted comment on the previous head leaves review due" '' \
      "$(HEAD_SHA=1111111111111111111111111111111111111111 jq -r "$SUBMITTED_FILTER" <<< "$COMMENTED_REVIEW")"
    check "pending review on the published head leaves review due" '' \
      "$(jq -c '[.[0] | .state = "PENDING" | del(.submitted_at)]' "$FIXTURE" | HEAD_SHA="$HEAD" jq -r "$SUBMITTED_FILTER")"
  else
    log_fail "submitted review filter is missing"
    FAILED=1
  fi
else
  log_warn "review-filter assertions skipped — jq not installed (fixture shape still asserted)"
fi

# --- LIVE host probes: WARN-ONLY by construction -------------------------------
# Useful (they catch an endpoint that starts refusing the skills' token) but never
# authoritative: they never set FAILED, never fall back to a third-party
# repository, and are skipped whole offline/unauthenticated. The behaviour they
# probe is already asserted above against the fixture.
if [ "${IS_OFFLINE:-false}" != "true" ] && command -v gh >/dev/null 2>&1 &&
  gh auth status >/dev/null 2>&1; then
  PROBE_REPO="${PAIR_HOST_PROBE_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null)}"
  PROBE_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)"
  if [ -n "$PROBE_REPO" ] && [ -n "$PROBE_SHA" ] &&
    gh api "repos/$PROBE_REPO/commits/$PROBE_SHA/status" --jq '.state' >/dev/null 2>&1; then
    log_succ "host: commit-statuses API reachable with the agent token ($PROBE_REPO)"
  else
    log_warn "host probe skipped — commit-statuses read not available"
  fi
  # A reviewed PR of THIS repository only — no external fallback.
  PROBE_PR=""
  for n in $(gh api "repos/$PROBE_REPO/pulls?state=all&per_page=10" --jq '.[].number' 2>/dev/null); do
    if [ "$(gh api "repos/$PROBE_REPO/pulls/$n/reviews?per_page=1" --jq 'length' 2>/dev/null)" = "1" ]; then
      PROBE_PR="$n"
      break
    fi
  done
  if [ -z "$PROBE_PR" ]; then
    log_warn "host probe skipped — no PR of $PROBE_REPO carries a native review"
  else
    SHAPE="$(gh api "repos/$PROBE_REPO/pulls/$PROBE_PR/reviews?per_page=1" \
      --jq '.[0] | (has("commit_id") and has("state") and (.user | has("type")))' 2>/dev/null)"
    [ "$SHAPE" = true ] &&
      log_succ "host: live reviews payload matches the fixture shape (#$PROBE_PR)" ||
      log_warn "host probe inconclusive — live reviews payload unreadable (#$PROBE_PR)"
    # The trap the recipe documents: `gh pr view --json reviews` carries NO bot flag.
    HAS_BOT_FLAG="$(gh pr view "$PROBE_PR" --repo "$PROBE_REPO" --json reviews \
      --jq '.reviews[0].author | has("is_bot")' 2>/dev/null)"
    [ "$HAS_BOT_FLAG" = false ] &&
      log_succ "host: gh pr view reviews exposes no bot flag (trap confirmed)" ||
      log_warn "host probe inconclusive — bot-flag trap not observable (#$PROBE_PR)"
  fi
else
  log_warn "live host probes skipped — offline or gh not authenticated (fixture assertions still ran)"
fi

# --- Round 3: the authorization context must be producer-pinned, the job must fail
# closed when interrupted, and neither doc may overclaim what `pair-review` proves.
audit "branch protection pins the producer of the authorization context" "$GITHUB_GUIDE" \
  '"checks": \[' 'app_id' '/apps/github-actions'
if grep -q '"contexts": \[' "$GITHUB_GUIDE"; then
  log_fail "payload still uses the legacy contexts form (any principal satisfies the gate)"; FAILED=1
else
  log_succ "payload uses the checks form (no unpinned required context)"
fi
audit "the companion repository settings are stated, not assumed" "$GITHUB_GUIDE" \
  'read-only' 'CODEOWNERS' 'require_code_owner_reviews'
audit "setup-gates carries the producer pin + pending-first as authorization properties" "$SETUP_GATES" \
  'app_id' 'pending result as its first step' 'anti-accident'
audit "pair-review is documented as anti-accident, not authorization" "$GITHUB_GUIDE" \
  'anti-accident' 'forgeable' 'What each context proves'
audit "pr-states.md draws the same distinction" "$GUIDELINE" \
  'anti-accident' 'forgeable' 'authorization'
audit "ADR-018 records the pin, the residual and the honest claim" "$ADR" \
  'app_id' 'anti-accident' 'forgeable' 'point-in-time'
# Pending FIRST: the status must be published before the job can fail or be cancelled,
# otherwise a stale lower-tier `success` survives the interruption.
PENDING_LINE="$(grep -n "state='pending' -f context='pair-explicit-approval'" "$GITHUB_GUIDE" | head -1 | cut -d: -f1)"
CHECKOUT_LINE="$(grep -n 'uses: actions/checkout' "$GITHUB_GUIDE" | head -1 | cut -d: -f1)"
RESOLVE_LINE="$(grep -n 'TIER="\$(resolve_tier' "$GITHUB_GUIDE" | head -1 | cut -d: -f1)"
if [ -n "$PENDING_LINE" ] && [ -n "$CHECKOUT_LINE" ] && [ -n "$RESOLVE_LINE" ] &&
  [ "$PENDING_LINE" -lt "$CHECKOUT_LINE" ] && [ "$PENDING_LINE" -lt "$RESOLVE_LINE" ]; then
  log_succ "approval job publishes pending BEFORE checkout/tier resolution (fails closed)"
else
  log_fail "approval job does not publish pending first (an interrupted run leaves a stale success)"; FAILED=1
fi
# Both merge paths — not just the reviewer's — carry the synthesis precondition.
POST_REVIEW_MERGE="$DATASET/.skills/process/implement/post-review-merge.md"
assert_file "$POST_REVIEW_MERGE" || exit 1
audit "implement Phase 4 (the author-side merge) runs the same precondition" "$POST_REVIEW_MERGE" \
  'merge_allowed' 'ready-to-merge' 'HALT' 'resolve_pr_state' 'human_approval_jq_filter'
if grep -q 'at least one approval' "$POST_REVIEW_MERGE"; then
  log_fail "implement Phase 4 still merges on 'at least one approval' (skips the synthesis)"; FAILED=1
else
  log_succ "implement Phase 4 no longer merges on an approval count"
fi
audit "pr-states.md names implement Phase 4 as a merge actor" "$GUIDELINE" \
  '/implement` Phase 4'
# The deferred solo-maintainer token is citable from every place that defers to it.
audit "pr-states.md cites the deferral issue" "$GUIDELINE" '#398'
audit "ADR-018 cites the deferral issue" "$ADR" '#398'
DOCS_PAGE="$REPO_ROOT/apps/website/content/docs/concepts/pr-state-flow.mdx"
ROOT_WOW="$REPO_ROOT/.pair/adoption/tech/way-of-working.md"
DATASET_WOW="$DATASET/.pair/adoption/tech/way-of-working.md"
for f in "$DOCS_PAGE" "$ROOT_WOW" "$DATASET_WOW"; do assert_file "$f" || exit 1; done
audit "the docs page cites the deferral issue" "$DOCS_PAGE" '398'
audit "this repo's way-of-working cites the deferral issue + the app pin" "$ROOT_WOW" '#398' 'app_id'
audit "the way-of-working TEMPLATE carries the full ordering (incl. the approval re-run)" \
  "$DATASET_WOW" 'same head SHA' 'github-implementation.md'
audit "publish-pr no longer describes its caller in the future tense" "$PUBLISH_PR" \
  "closing phase (Step 3.3)"
if grep -q 'future closing phase' "$PUBLISH_PR" || grep -q 'wired in #256' "$PUBLISH_PR"; then
  log_fail "publish-pr still documents /implement as a future caller"; FAILED=1
else
  log_succ "publish-pr documents /implement's closing phase as the current caller"
fi
audit "the host evidence table states what kind of artifact it is" "$GITHUB_GUIDE" \
  'point-in-time' 're-running the ordering steps'

# --- Story #398: the solo-maintainer approval token, executed against a fixture -
# The token is the ALTERNATIVE satisfaction path for 🔴 on a repository that cannot
# produce a non-author human review. Its predicate decides authorization, so it is
# executed here — offline, deterministic — exactly like the review predicate above.
COMMENTS_FIXTURE="$REPO_ROOT/scripts/smoke-tests/fixtures/github-pr-comments.json"
PERMS_FIXTURE="$REPO_ROOT/scripts/smoke-tests/fixtures/github-collaborator-permissions.json"
assert_file "$COMMENTS_FIXTURE" || exit 1
assert_file "$PERMS_FIXTURE" || exit 1
audit "comment fixture carries the host-asserted fields the token filter reads" "$COMMENTS_FIXTURE" \
  '"author_association"' '"performed_via_github_app"' '"type"' '"login"'
audit "the token predicate ships in the evaluator, not as doc prose" "$EVALUATOR" \
  'human_token_approval_jq_filter' 'human_token_approval_actor_jq_filter' \
  'human_token_approval_login_jq_filter' 'token_approver_login' 'token_permission_sufficient' \
  'token_denied_desc' 'TOKEN_PERMISSION_UNKNOWN' 'token_blocked_by_author_exclusion' \
  'solo_approval_token_body' 'author_association' 'performed_via_github_app' \
  'confirmation, not independent review'
if command -v jq >/dev/null 2>&1; then
  # Same discipline as the review filter above: the predicate under test is the
  # SHIPPED text, sourced from pr-state.sh, pushed through the same
  # `jq … | grep -c .` pipeline the documented job uses — no transliteration.
  TOKEN_FILTER="$(human_token_approval_jq_filter)"
  ACTOR_FILTER="$(human_token_approval_actor_jq_filter)"
  LOGIN_FILTER="$(human_token_approval_login_jq_filter)"
  TOKEN_HEAD='cc1fba122f0c912ba01288fe90ab2632e7e41057'
  # The repository under test is MULTI-human by default: the opt-in is unset and the
  # PR author is `pr-author`, so the author exclusion is live (the single-human
  # declaration is exercised separately below).
  PR_AUTHOR=pr-author
  SOLO_APPROVAL_TOKEN=
  export PR_AUTHOR SOLO_APPROVAL_TOKEN
  count_tokens() { # count_tokens <head-sha>
    HEAD_SHA="$1" jq -r "$TOKEN_FILTER" "$COMMENTS_FIXTURE" | grep -c . || true
  }
  matched_ids() { # matched_ids <head-sha> <id>…  — how many of <id>… the filter matched
    local head="$1"; shift
    HEAD_SHA="$head" jq -r "$TOKEN_FILTER" "$COMMENTS_FIXTURE" |
      grep -c "$(printf '%s\\|' "$@" | sed 's/\\|$//')" || true
  }
  # AC1: human maintainers' tokens on the current head are candidates. Eight qualify
  # with the author exclusion live — `solo-maintainer` (OWNER), `second-human`
  # (COLLABORATOR) three times: plain, after a CLOSED fence, and after an HTML comment
  # — plus three rendering-visible tokens beside exotic markup (round 6 below: nested
  # HTML comment, token between two closed fences, mid-line fence opener) — plus
  # `org-member-readonly`, whom only the SERVER-SIDE permission read below can
  # reject. The Bot, App-attributed, drive-by, stale, withdrawn, quoted, indented,
  # FENCED, HTML-commented and author tokens must all be absent.
  check "tokens accepted for human non-author maintainers on the current head" 8 \
    "$(count_tokens "$TOKEN_HEAD")"
  # AC3: a force-push moves the head; no comment names the new one, so the token is void.
  check "token void after a force-push (head no longer named)" 0 \
    "$(count_tokens 2222222222222222222222222222222222222222)"
  # AC5 + Technical Risks row 1: neither a Bot actor, nor a body that CLAIMS a human
  # actor, nor an App-attributed comment can satisfy it — the actor is host-asserted.
  check "bot / app-attributed / actor-claiming tokens rejected" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609004 3237609005 3237609009)"
  # A repository read grants comment rights to anyone, so a NONE association is out.
  check "a drive-by reader's token is rejected (no repository association)" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609006)"
  # Removed-then-re-added: the CURRENT body is what counts, so a withdrawn token stops counting.
  check "a withdrawn (edited-away) token no longer counts" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609007)"
  # --- #472 review round 1 -----------------------------------------------------
  # Critical: without an author exclusion, the PR author self-satisfies 🔴 on ANY
  # repository — the state of every 🔴 PR before someone reviews it. Comment
  # 3237609010 is `pr-author`, OWNER, human, on the current head.
  check "the PR author cannot self-satisfy 🔴 (opt-in OFF)" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609010)"
  check "…and no audit line names the author as approver" "" \
    "$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" | grep '^pr-author ' || true)"
  # The paired success path: the SAME comment counts once the repository has declared
  # itself single-human — that declaration is what the token is a fallback for.
  check "the PR author's token counts once the repo declares itself single-human" 1 \
    "$(SOLO_APPROVAL_TOKEN=true HEAD_SHA="$TOKEN_HEAD" jq -r "$TOKEN_FILTER" \
      "$COMMENTS_FIXTURE" | grep -c '3237609010' || true)"
  # #472 round 3 — the opt-in is a value typed into a free-text Actions Variables box.
  # A case-SENSITIVE comparison made `True`/`TRUE` silently declare nothing, which is
  # indistinguishable on the PR from never having set the variable.
  for optin in true True TRUE ' true '; do
    check "opt-in '$optin' declares the repository single-human" 1 \
      "$(SOLO_APPROVAL_TOKEN="$optin" HEAD_SHA="$TOKEN_HEAD" jq -r "$TOKEN_FILTER" \
        "$COMMENTS_FIXTURE" | grep -c '3237609010' || true)"
  done
  # …and only that word does. `1`/`yes`/`false` are NOT the opt-in: the exclusion stays.
  for notoptin in 1 yes false ''; do
    check "opt-in '${notoptin:-<unset>}' keeps the author exclusion live" 0 \
      "$(SOLO_APPROVAL_TOKEN="$notoptin" HEAD_SHA="$TOKEN_HEAD" jq -r "$TOKEN_FILTER" \
        "$COMMENTS_FIXTURE" | grep -c '3237609010' || true)"
  done
  # Major: GitHub's own "Quote reply" (`> /approve <real sha>`) must not approve on
  # the quoter's behalf — 3237609012 explicitly declines in the same comment. Nor may
  # an indented code block or an inline-backtick mention (3237609013).
  check "a quote-reply of the token does not approve (nor an indented/backticked one)" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609012 3237609013)"
  check "…and neither is ever published as the approver" "" \
    "$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" |
      grep '^quoting-collab \|^doc-writing-collab ' || true)"
  # --- #472 review round 2 -----------------------------------------------------
  # Major: the line anchor does NOT cover a FENCED block — a fence puts the command at
  # column 0 of its own line, which is exactly the shape a maintainer produces when
  # explaining the procedure (and the shape this repo's own guide uses to show it).
  # 3237609015 fences the REAL head SHA and declines in the same comment; 3237609016
  # does the same with `~~~`. Both are write-level collaborators, so nothing else in
  # the two stages would have stopped them.
  check "a token inside a code fence does not approve (backtick or tilde)" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609015 3237609016)"
  check "…and no fenced quoter is ever published as the approver" "" \
    "$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" |
      grep '^fencing-collab \|^tilde-fencer ' || true)"
  # The paired SUCCESS path: stripping fences must not swallow a genuine token that
  # merely sits next to one. 3237609017 pastes a test log in a CLOSED fence and then
  # approves on its own line.
  check "a genuine token beside a closed fence still counts" 1 \
    "$(matched_ids "$TOKEN_HEAD" 3237609017)"
  # --- #472 review round 3 -----------------------------------------------------
  # Minor: round 2's strip was a backtick-PARITY heuristic, and three shapes GitHub
  # renders as code (or as nothing at all) still counted — and published their author
  # in the audit line, which is guarantee property #2.
  #   3237609018 an HTML comment: INVISIBLE in the rendered comment,
  #   3237609019 an inline ```gh``` span mid-line: the parity split's join("\n")
  #              MANUFACTURED a line boundary the raw body does not have,
  #   3237609020 the token glued to a closing fence: a closing fence may not carry
  #              trailing content, so GitHub leaves the fence OPEN and renders the
  #              token as code — the round-2 failure in a malformed-fence variant.
  check "an HTML-commented, inline-spanned or fence-glued token does not approve" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609018 3237609019 3237609020)"
  check "…and none of the three is ever published as the approver" "" \
    "$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" |
      grep '^hidden-commenter \|^inline-spanner \|^glue-fencer ' || true)"
  # The paired SUCCESS path: dropping HTML comments must not swallow a genuine token
  # that merely shares the body with one. 3237609021 does exactly that.
  check "a genuine token beside an HTML comment still counts" 1 \
    "$(matched_ids "$TOKEN_HEAD" 3237609021)"
  # --- #472 review round 6: re-review battery over the round-4 escalation ---------
  # The escalation named three shapes GitHub renders as code/invisible against an
  # absolute strip claim. Probed against the SHIPPED predicate, all three agree with
  # GitHub's rendering here — and so do their neighbours, which this battery pins so
  # the strip cannot regress silently:
  #   3237609022 a NESTED HTML comment (`<!-- <!-- -->` ends at the first `-->`;
  #              the token line is visible text) — counts, as rendered.
  #   3237609023 a token BETWEEN two closed fences (visible paragraph) — counts.
  #   3237609024 a mid-LINE fence opener (`text \`\`\`` opens no fence; the token
  #              line is a visible paragraph continuation) — counts. A bare
  #              backtick-parity split swallowed this one; the line-anchored split
  #              keeps it.
  check "rendering-visible tokens beside exotic markup still count" 3 \
    "$(matched_ids "$TOKEN_HEAD" 3237609022 3237609023 3237609024)"
  #   3237609025 glued to a `~~~` closer (a closing fence takes no trailing content,
  #              so GitHub leaves the fence open and renders the token as code).
  #   3237609026 inside a 4-space-indented fence (indented code block; the anchor
  #              rejects the indented line anyway — the documented residual holds).
  check "a token glued to a tilde fence or inside an indented fence does not approve" 0 \
    "$(matched_ids "$TOKEN_HEAD" 3237609025 3237609026)"
  check "…and neither is ever published as the approver" "" \
    "$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" |
      grep '^tilde-glued-collab \|^indented-fencer ' || true)"
  # Minor: HEAD_SHA is concatenated INTO a regex, so a 40-char metacharacter string
  # must be refused by the `^[0-9a-f]{40}$` guard, not merely by its length.
  check "a 40-character metacharacter 'head' matches nothing" 0 \
    "$(count_tokens '........................................')"
  check "a 40-character non-hex 'head' matches nothing" 0 \
    "$(count_tokens 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')"
  # Never satisfiable with an unset head: an empty HEAD_SHA must not degrade to "any token".
  check "an unset head SHA accepts nothing (fail-safe)" 0 "$(count_tokens '')"
  # --- stage 2: the server-side permission read IS the authorization -------------
  # Major: `author_association: MEMBER` means "member of the owning organization",
  # never "has push access on THIS repository". 3237609011 is such a member and
  # clears stage 1; only the collaborators-permission read rejects it.
  check "a read-only org MEMBER clears stage 1 (which is why stage 2 exists)" 1 \
    "$(matched_ids "$TOKEN_HEAD" 3237609011)"
  fixture_permission() { jq -r --arg l "$1" '.[$l] // "none"' "$PERMS_FIXTURE"; }
  for lvl in admin maintain write; do
    if token_permission_sufficient "$lvl" 2>/dev/null; then
      log_succ "permission '$lvl' authorizes a token"
    else
      log_fail "permission '$lvl' must authorize a token"; FAILED=1
    fi
  done
  for lvl in read triage none '' pull bogus; do
    if token_permission_sufficient "$lvl" 2>/dev/null; then
      log_fail "permission '${lvl:-<empty>}' must NOT authorize a token"; FAILED=1
    else
      log_succ "permission '${lvl:-<empty>}' is refused"
    fi
  done
  check "a read-only org MEMBER is refused by the server-side permission read" "" \
    "$(token_approver_login fixture_permission org-member-readonly 2>/dev/null || true)"
  check "no lookup command ⇒ no approver (fail-safe)" "" \
    "$(token_approver_login '' solo-maintainer 2>/dev/null || true)"
  check "no candidates ⇒ no approver" "" \
    "$(token_approver_login fixture_permission 2>/dev/null || true)"
  # --- #472 review round 2: a rejection at stage 2 must say WHICH rejection ------
  # Major: folding a 403/5xx onto `none` published the byte-identical "no token was
  # posted" description, so a maintainer whose token could not be authorized was told
  # to post the token they had just posted. `unreachable-api` maps to the
  # $TOKEN_PERMISSION_UNKNOWN sentinel in the fixture, i.e. "the lookup could not
  # answer" — distinct from `drive-by-reader`'s definitive `none`.
  rc_of() { # rc_of <login>… — token_approver_login's exit code
    token_approver_login fixture_permission "$@" >/dev/null 2>&1
    echo $?
  }
  check "no candidate at all ⇒ exit 1 (nothing was posted)" 1 "$(rc_of)"
  check "candidates, none write-level ⇒ exit 2 (definitively unauthorized)" 2 \
    "$(rc_of org-member-readonly drive-by-reader)"
  check "an unanswerable permission lookup ⇒ exit 3, never 'no token'" 3 \
    "$(rc_of unreachable-api)"
  check "a write-level candidate still wins past an unanswerable one" second-human \
    "$(token_approver_login fixture_permission unreachable-api second-human 2>/dev/null || true)"
  # --- #472 review round 3: the STAGE-1 twin of that stage-2 failure ------------
  # Major: with the opt-in unset, the PR AUTHOR's own token never reaches stage 2 —
  # stage 1 drops it, CANDIDATES is empty and `token_approver_login` exits 1, i.e. the
  # byte-identical "nothing was posted" description. The solo maintainer who has not
  # yet run `gh variable set PAIR_SOLO_APPROVAL_TOKEN` is told to post the token they
  # just posted, and the variable that would fix it is named NOWHERE on the PR. The
  # gate re-runs stage 1 with the opt-in FORCED on and asks whether the author is what
  # the exclusion dropped.
  FORCED_CANDIDATES="$(SOLO_APPROVAL_TOKEN=true HEAD_SHA="$TOKEN_HEAD" \
    jq -r "$LOGIN_FILTER" "$COMMENTS_FIXTURE" | awk '!seen[$0]++')"
  # shellcheck disable=SC2086
  if token_blocked_by_author_exclusion pr-author $FORCED_CANDIDATES; then
    log_succ "the author's own token is recognised as blocked by the exclusion, not absent"
  else
    log_fail "the author's token must be detectable as blocked by the author exclusion"; FAILED=1
  fi
  if token_blocked_by_author_exclusion pr-author solo-maintainer second-human; then
    log_fail "a token from someone else must NOT be reported as the author's"; FAILED=1
  else
    log_succ "a token from someone else is not reported as the author's"
  fi
  if token_blocked_by_author_exclusion '' pr-author; then
    log_fail "an unresolved PR author must never match a candidate (fail-safe)"; FAILED=1
  else
    log_succ "an unresolved PR author matches nothing (fail-safe)"
  fi
  DESC_NONE="$(token_denied_desc 1 "$TOKEN_HEAD" '')"
  DESC_PERM="$(token_denied_desc 2 "$TOKEN_HEAD" org-member-readonly)"
  DESC_ERR="$(token_denied_desc 3 "$TOKEN_HEAD" unreachable-api)"
  DESC_AUTHOR="$(token_denied_desc 4 "$TOKEN_HEAD" pr-author)"
  check "the 'no token posted' description still tells the maintainer what to post" \
    "risk:red — needs a non-author human approval, or /approve $TOKEN_HEAD posted by a human maintainer (D10)" \
    "$DESC_NONE"
  case "$DESC_AUTHOR" in
  *"PR author"*"PAIR_SOLO_APPROVAL_TOKEN"*) log_succ "the author-exclusion description names the cause and the variable that lifts it" ;;
  *) log_fail "the author-exclusion description must name the author and PAIR_SOLO_APPROVAL_TOKEN: $DESC_AUTHOR"; FAILED=1 ;;
  esac
  for pair_desc in "unauthorized:$DESC_PERM" "lookup-failure:$DESC_ERR" "author-exclusion:$DESC_AUTHOR"; do
    if [ "${pair_desc#*:}" = "$DESC_NONE" ]; then
      log_fail "the ${pair_desc%%:*} description is byte-identical to 'no token was posted'"; FAILED=1
    else
      log_succ "the ${pair_desc%%:*} description is distinguishable from 'no token was posted'"
    fi
  done
  case "$DESC_PERM" in
  *"org-member-readonly"*"not write-level"*) log_succ "the unauthorized description names the login and the reason" ;;
  *) log_fail "the unauthorized description must name the login and the reason: $DESC_PERM"; FAILED=1 ;;
  esac
  case "$DESC_ERR" in
  *"a token was posted"*"lookup failed"*) log_succ "the lookup-failure description says a token WAS posted and points at the log" ;;
  *) log_fail "the lookup-failure description must say a token was posted and name the API failure: $DESC_ERR"; FAILED=1 ;;
  esac
  # All three forms are POSTed as a status `description`, capped at 140 characters by
  # the API — over it the POST is refused and the pending placeholder stands.
  LONGEST_LOGIN="$(printf '%039d' 0)"
  for code in 1 2 3 4; do
    D="$(token_denied_desc "$code" "$TOKEN_HEAD" "$LONGEST_LOGIN")"
    if [ "${#D}" -le 140 ]; then
      log_succ "denial description $code fits the 140-char cap at a 39-char login (${#D})"
    else
      log_fail "denial description $code exceeds the 140-char cap (${#D})"; FAILED=1
    fi
  done
  # The whole documented decision, end to end, exactly as the job runs it.
  CANDIDATES="$(HEAD_SHA="$TOKEN_HEAD" jq -r "$LOGIN_FILTER" "$COMMENTS_FIXTURE" | awk '!seen[$0]++')"
  # shellcheck disable=SC2086
  APPROVER="$(token_approver_login fixture_permission $CANDIDATES 2>/dev/null || true)"
  check "the authorized approver is a write-level human, not the read-only member" \
    solo-maintainer "$APPROVER"
  # AC2 audit trail: who approved, on which head, when — read from the host fields,
  # and only for the actor stage 2 authorized.
  AUDIT="$(HEAD_SHA="$TOKEN_HEAD" jq -r "$ACTOR_FILTER" "$COMMENTS_FIXTURE" |
    grep "^$APPROVER approved head " | tail -1)"
  check "the audit line names the host-asserted actor and the head" \
    "solo-maintainer approved head cc1fba122f0c at 2026-08-28T10:00:00Z" "$AUDIT"
  # The published `description` is capped at 140 characters by the API: over it, the
  # POST is refused, `set -euo pipefail` aborts the step and the pending placeholder
  # stands — a permanently unmergeable 🔴 PR. Check the WORST case, a 39-char login.
  LONGEST_DESC="$(printf '%039d approved head %.12s at 2026-08-28T10:00:00Z — confirmation, not independent review' \
    0 "$TOKEN_HEAD")"
  if [ "${#LONGEST_DESC}" -le 140 ]; then
    log_succ "the audit description fits the 140-char status cap even at a 39-char login (${#LONGEST_DESC})"
  else
    log_fail "the audit description exceeds the 140-char status cap (${#LONGEST_DESC})"; FAILED=1
  fi
  # AC4 regression: the review-based path is unchanged by the token's arrival.
  check "review path still counts the human non-author approval" 1 \
    "$(HEAD_SHA=cc1fba122f0c912ba01288fe90ab2632e7e41057 PR_AUTHOR=pr-author \
      jq -r "$(human_approval_jq_filter)" \
      "$REPO_ROOT/scripts/smoke-tests/fixtures/github-pr-reviews.json" | grep -c . || true)"
  # The token body a maintainer is told to post is generated from ONE shipped text.
  check "the documented token body is generated, not hand-copied" \
    "/approve $TOKEN_HEAD" "$(solo_approval_token_body "$TOKEN_HEAD")"
  unset PR_AUTHOR SOLO_APPROVAL_TOKEN
else
  log_warn "token-filter assertions skipped — jq not installed (fixture shape still asserted)"
fi
# The job must try the REVIEW path first and only then the token (AC4: never a
# replacement), paginate the comments query, authorize server-side, and keep the pin.
audit "the job wires the token as the alternative, after the review path" "$GITHUB_GUIDE" \
  'human_token_approval_jq_filter' 'api --paginate "repos/\$REPO/issues/\$PR/comments"' \
  'solo-maintainer' 'confirmation, not independent review'
audit "the job authorizes the actor server-side and threads the single-human opt-in" "$GITHUB_GUIDE" \
  'collaborators/\$1/permission' 'token_approver_login' \
  'SOLO_APPROVAL_TOKEN: \${{ vars.PAIR_SOLO_APPROVAL_TOKEN }}'
audit "the comment trigger is body-filtered on created, so ordinary comments cost nothing" \
  "$GITHUB_GUIDE" "contains(github.event.comment.body, '/approve')"
# #472 round 3: `concurrency` is evaluated at RUN level, before any job `if:`, and a
# newer run queued into a group CANCELS the group's pending run. Making comment runs
# merely non-cancelling left them cancellABLE: one ordinary "thanks!" ten seconds after
# a token dropped the token run entirely. A comment run must therefore have its OWN
# group, keyed by the comment id — it neither cancels nor is cancelled.
audit "a comment-triggered run gets its own concurrency group, keyed by comment id" "$GITHUB_GUIDE" \
  "github.event_name == 'issue_comment' && github.event.comment.id"
if grep -q "cancel-in-progress: \${{ github.event_name != 'issue_comment' }}" "$GITHUB_GUIDE"; then
  log_fail "comment runs still SHARE the evaluation group — a queued run can drop them"; FAILED=1
else
  log_succ "comment runs no longer share the evaluation group"
fi
audit "the guide states what an ordinary comment costs per ACTION, not in general" "$GITHUB_GUIDE" \
  'ordinary comment .*created.* spends no Actions minutes'
audit "the guide reports a permission-lookup failure as such, not as 'no token'" "$GITHUB_GUIDE" \
  'token_denied_desc' 'TOKEN_PERMISSION_UNKNOWN' 'HTTP 404' 'administration: read'
if grep -q 'no additional API call\|pays no extra API call' "$GITHUB_GUIDE"; then
  log_fail "the guide still claims the token path costs a multi-human repo no API call"; FAILED=1
else
  log_succ "the guide no longer claims the token branch is free for a multi-human repo"
fi
# Ordering is a property OF THE JOB, so it is read inside the job's own body — not
# across the whole guide. `Dedicated review identity` (#218) documents an identity
# write probe that also calls `issues/$PR/comments`; document-wide, that unrelated
# line is the FIRST comments call in the file and the comparison silently becomes
# "the probe vs. the review query" instead of "the token path vs. the review path".
# Scoping to the job keeps the asserted property intact (same reason the vitest AC4
# assertion uses `sectionBetween`) — an undelimitable job section fails, never passes.
JOB_SECTION="$(section_between "$GITHUB_GUIDE" '### `pair-explicit-approval` job' \
  '### The solo-maintainer approval token')"
REVIEW_QUERY_LINE="$(printf '%s\n' "$JOB_SECTION" | grep -n 'pulls/\$PR/reviews' | head -1 | cut -d: -f1)"
TOKEN_QUERY_LINE="$(printf '%s\n' "$JOB_SECTION" | grep -n 'issues/\$PR/comments' | head -1 | cut -d: -f1)"
if [ -z "$JOB_SECTION" ]; then
  log_fail "the \`pair-explicit-approval\` job section is not delimitable — AC4 unverifiable"; FAILED=1
elif [ -n "$REVIEW_QUERY_LINE" ] && [ -n "$TOKEN_QUERY_LINE" ] &&
  [ "$REVIEW_QUERY_LINE" -lt "$TOKEN_QUERY_LINE" ]; then
  log_succ "the review path is evaluated before the token path (review stays preferred)"
else
  log_fail "the token path is not subordinate to the review path (AC4)"; FAILED=1
fi
audit "pr-states.md describes the token honestly for solo adopters" "$GUIDELINE" \
  'confirmation, not independent review' '/approve'
audit "ADR-018 records the guarantee, the limit and the #218 dependency" "$ADR" \
  'confirmation, not independent review' '#218' 'shared credentials' 'dedicated identity'

if [ "$FAILED" -ne 0 ]; then
  log_fail "$TEST_NAME had failures"; exit 1
fi
log_succ "$TEST_NAME passed"
