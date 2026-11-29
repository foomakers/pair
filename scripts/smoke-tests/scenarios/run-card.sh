#!/usr/bin/env bash
# US-487 T-5 — `pair-cli run --card` end to end against the REAL CLI and the REAL cycle scripts.
#
# Every unit suite injects a fake bridge or a fake driver, which is how the story's canary found
# seven driver defects no unit test could see. This scenario runs the built/packaged CLI in a
# scratch git repository carrying byte copies of `pair-workflow-cycle`'s scripts and the agent
# definitions, with this repository's own board mapping. Only the two EXTERNAL processes are
# stood in for: the operator's `gh` (the card) and the engine (`claude` on PATH: it records how it
# was started, emits a success terminal event and publishes NO handoff — a dead dispatch).
#
# Hermetic: no network, no real engine, no real tracker.

OFFLINE_SAFE=true

source "$(dirname "$0")/../lib/utils.sh"

TEST_NAME="run --card (delivery-cycle coordinator entry)"
echo "=== Running $TEST_NAME ==="

if [ -z "${REPO_ROOT:-}" ]; then
  REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
fi
ensure_tmp_dir

WORK="$(setup_workspace "run-card")"
MAIN="$WORK/main"
STORY_WT="$WORK/pair-worktrees/main/12"
STUB="$WORK/bin"
CARDS="$WORK/cards"
ENGINE_LOG="$WORK/engine.log"
mkdir -p "$MAIN" "$STUB" "$CARDS"

# ── the scratch repository ─────────────────────────────────────────────────────────────────
git -C "$MAIN" init -q -b main
git -C "$MAIN" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
git -C "$MAIN" update-ref refs/remotes/origin/main HEAD

install_cycle_skill() {
  mkdir -p "$MAIN/.claude/skills/pair-workflow-cycle"
  cp -R "$REPO_ROOT/.claude/skills/pair-workflow-cycle/." "$MAIN/.claude/skills/pair-workflow-cycle/"
}
install_cycle_skill
mkdir -p "$MAIN/.claude/agents" "$MAIN/.pair/adoption/tech"
cp "$REPO_ROOT"/.claude/agents/*.md "$MAIN/.claude/agents/"
for skill in pair-process-refine-story pair-process-plan-tasks pair-process-implement; do
  mkdir -p "$MAIN/.claude/skills/$skill" && : >"$MAIN/.claude/skills/$skill/SKILL.md"
done
cat >"$MAIN/.pair/adoption/tech/way-of-working.md" <<'EOF'
# Way of Working

## State Mapping

| Board State | Macrostate  |
| ----------- | ----------- |
| Todo        | Draft       |
| Refined     | Ready       |
| In Progress | In Progress |
| Done        | Done        |
EOF

# ── the two external processes ─────────────────────────────────────────────────────────────
# Cards: #11 Todo (Draft on this board), #12 Refined + task breakdown (Ready).
card() { printf '{"title":%s,"body":%s}\n' "\"$2\"" "\"**Status**: $3\\n\\n$4\"" >"$CARDS/$1.json"; }
card 11 "Draft story" "Todo" ""
card 12 "Ready story" "Refined" "## Task Breakdown\\n\\n- [ ] **T-1**: build it\\n"

cat >"$STUB/gh" <<EOF
#!/usr/bin/env node
const a = process.argv.slice(2)
if (a[0] !== 'issue' || a[1] !== 'view') process.exit(1)
const card = JSON.parse(require('fs').readFileSync('$CARDS/' + a[2] + '.json', 'utf8'))
process.stdout.write(a.includes('-q') ? card.body : JSON.stringify(card))
EOF
cat >"$STUB/claude" <<EOF
#!/usr/bin/env node
require('fs').appendFileSync('$ENGINE_LOG', JSON.stringify(process.argv.slice(2)) + '\n')
const prompt = process.argv.join(' ')
if (process.env.PAIR_SELECTION_ITEMS && prompt.includes('PAIR-ROOT-CANDIDATES')) {
  const fs = require('fs')
  const cp = require('child_process')
  const path = require('path')
  const root = process.env.PAIR_SELECTION_ROOT || process.cwd()
  const resolver = path.join(root, '.claude/skills/pair-next/control-state.mjs')
  const status = /--status ([A-Za-z,]+)/.exec(prompt)?.[1]
  if (!status) throw new Error('selection prompt omitted --status')
  const invoke = (command, value) => JSON.parse(cp.execFileSync(process.execPath,
    [resolver, command, root, value], { encoding: 'utf8' }))
  const allowed = invoke('status-filter', status)
  const candidates = []
  const observed = []
  for (const id of ['16', '17', '18', '19']) {
    const card = JSON.parse(fs.readFileSync(path.join(process.env.PAIR_SELECTION_ITEMS, id + '.json')))
    const boardState = /\*\*Status\*\*: ([^\n]+)/.exec(card.body)?.[1]
    const state = invoke('resolve', JSON.stringify({ ...card, boardState }))
    observed.push({ id, state })
    if (state.outOfProcess || state.macrostate === 'Done' || !allowed.includes(state.macrostate)) continue
    candidates.push({ id, title: card.title, branch: '', tier: 'risk:green', labels: ['risk:green'], macrostate: state.macrostate })
  }
  fs.writeFileSync(process.env.PAIR_SELECTION_TRACE, JSON.stringify({ allowed, observed, selected: candidates.map(c => c.id) }))
  const warnings = observed.flatMap(item => item.state.warnings)
  const result = warnings.join('\n') + '\nPAIR-ROOT-CANDIDATES: ' + JSON.stringify({ candidates })
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result }) + '\n')
  process.exit(0)
}
// A --parallel selection reads PAIR-ROOT-CANDIDATES from the stream: answer it with an empty set.
const result = prompt.includes('PAIR-ROOT-CANDIDATES') ? 'PAIR-ROOT-CANDIDATES: {"candidates":[]}' : ''
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result }) + '\n')
EOF
chmod +x "$STUB/gh" "$STUB/claude"
export PATH="$STUB:$PATH"
export PAIR_GH_BIN="$STUB/gh"

cd "$MAIN" || exit 1
spawns() { [ -f "$ENGINE_LOG" ] && wc -l <"$ENGINE_LOG" | tr -d ' ' || echo 0; }
FAILED=0
fail() { log_fail "$1"; FAILED=1; }

# ── 2. AC14 amended: unattended runs never start a preparation skill ───────────────────────────
log_info "Test 2: Todo card, --autonomous ⇒ clean skip, 'needs a human', nothing spawned"
before="$(spawns)"
run_pair run --card 11 --autonomous || fail "autonomous Todo card exited non-zero"
assert_output_contains "needs a human" || FAILED=1
[ "$(spawns)" = "$before" ] || fail "an unattended preparation skill was spawned"

# ── 3. US-488: an unknown --profile HALTs profile-unresolved naming the sources it searched, before
#    any spawn (never a silent fall back to the KB default, never the retired #487 reserved refusal) ─
log_info "Test 3a: unknown --profile, no workflowProfiles declared ⇒ profile-unresolved, searched nothing"
: >"$ENGINE_LOG"
if run_pair run --card 12 --profile x; then fail "an unknown --profile was accepted"; fi
assert_output_contains "profile-unresolved: profile 'x' (argument) was not found" || FAILED=1
assert_output_contains "Searched: nothing — pair.config.json declares no workflowProfiles.files/inline" || FAILED=1
assert_output_contains "Known profiles: none" || FAILED=1
if grep -Fq "reserved until #488" "$TMP_DIR/last_cmd_output.log"; then fail "--profile still refused as reserved"; fi
[ "$(spawns)" = "0" ] || fail "a stage was spawned under an unresolved profile"

log_info "Test 3b: unknown --profile, files + inline declared ⇒ profile-unresolved naming both sources"
mkdir -p "$MAIN/profiles"
printf '{"name":"deep"}\n' >"$MAIN/profiles/deep.json"
printf '{"workflowProfiles":{"files":["profiles/*.json"],"inline":{"fast":{}}}}\n' >"$MAIN/pair.config.json"
if run_pair run --card 12 --profile x; then fail "an unknown --profile was accepted"; fi
assert_output_contains "profile-unresolved: profile 'x' (argument) was not found" || FAILED=1
assert_output_contains "Searched: files profiles/*.json; inline (fast)" || FAILED=1
assert_output_contains "Known profiles: deep, fast" || FAILED=1
[ "$(spawns)" = "0" ] || fail "a stage was spawned under an unresolved profile"
rm -rf "$MAIN/profiles" "$MAIN/pair.config.json"

# ── 4. AC1/AC10: a Ready card enters the real cycle at implement (US-506: no up-front contract);
#    a dead dispatch is a process fault: recovered under autoRecoveryRounds, then parked awaiting-human (#646) ─────────────────────────────────────────────────────
log_info "Test 4: Ready card, --autonomous ⇒ transparency block, real scripts, dead dispatch parks awaiting-human"
: >"$ENGINE_LOG"
if run_pair run --card 12 --autonomous; then fail "a dead dispatch reported success"; fi
assert_output_contains "Worktree root: $WORK/pair-worktrees/main" || FAILED=1
assert_output_contains "Dispatch ceiling: none" || FAILED=1
assert_output_contains "Cycle status: awaiting-human" || FAILED=1
assert_output_contains "resume token implement:a0:dead-dispatch" || FAILED=1
grep -q "/pair-workflow-implement-phase" "$ENGINE_LOG" || fail "the implement stage was never dispatched"
if grep -q "/pair-workflow-red-spec" "$ENGINE_LOG"; then fail "a fresh card dispatched a preparation before any code"; fi
[ -d "$STORY_WT" ] || fail "the story worktree was not created under the script's root"

# US-701 AC-5: named workflows replace the retired loop flags.
log_info "Test 4b: named workflow validates without launching an engine"
mkdir -p "$MAIN/.pair/adoption/tech/workflows"
cat > "$MAIN/.pair/adoption/tech/workflows/smoke.yaml" <<'EOF'
version: 1
name: smoke
steps:
  implement:
    kind: implement
EOF
: >"$ENGINE_LOG"
run_pair run smoke --card 12 --dry-run || fail "named workflow dry run failed"
assert_output_contains "Dry run:" || FAILED=1
[ "$(spawns)" = "0" ] || fail "dry run spawned an engine"

# ── 5. AC11: the FIRST stage's missing agent definition HALTs agent-definition-missing before any
#    spawn (the role is checked per packet: a later stage's role is checked when that stage is due) ─
log_info "Test 5: a missing first-stage agent definition HALTs agent-definition-missing"
mv "$MAIN/.claude/agents/pair-implementer.md" "$WORK/role.md"
rm -rf "$MAIN/.pair/working/runs"
: >"$ENGINE_LOG"
if run_pair run --card 12 --autonomous; then fail "missing role was accepted"; fi
assert_output_contains "agent-definition-missing" || FAILED=1
[ "$(spawns)" = "0" ] || fail "a stage was spawned without its role"
mv "$WORK/role.md" "$MAIN/.claude/agents/pair-implementer.md"

# ── 6. Edge case: the story worktree exists on another branch ⇒ worktree-conflict ──────────────
log_info "Test 6: story worktree on another branch HALTs worktree-conflict before any spawn"
git -C "$MAIN" worktree remove --force "$STORY_WT"
git -C "$MAIN" worktree add -q -b other "$STORY_WT" origin/main
: >"$ENGINE_LOG"
if run_pair run --card 12 --autonomous; then fail "worktree conflict was accepted"; fi
assert_output_contains "worktree-conflict" || FAILED=1
[ "$(spawns)" = "0" ] || fail "a stage was spawned over a conflicting worktree"

# ── 7. AC11: skill-missing HALTs naming pair-workflow-cycle ────────────────────────────────────
log_info "Test 7: pair-workflow-cycle not installed ⇒ skill-missing"
rm -rf "$MAIN/.claude/skills/pair-workflow-cycle"
if run_pair run --card 12 --autonomous; then fail "missing skill was accepted"; fi
assert_output_contains "skill-missing: pair-workflow-cycle" || FAILED=1

if [ "$FAILED" -ne 0 ]; then
  echo "=== $TEST_NAME FAILED ==="
  exit 1
fi
echo "=== $TEST_NAME Passed ==="
