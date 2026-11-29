#!/usr/bin/env bash
# US-219 T10 / AC2 + AC3 — the batch engine and its agents actually land on disk.
#
# Every other check on this story reads config.json or the dataset. This one runs the real
# CLI into a scratch project and looks at what appeared, because a registry can be declared
# correctly and still install nothing: a wrong `source`, a target the resolver rejects, or a
# file the packager never bundled all produce a green config and an empty directory.
#
# The engine and the agent definitions are asserted TOGETHER on purpose. A workflow installed
# without the agent types it dispatches to is the half-installed state that fails at an
# adopter's first batch, long after install reported success.
source "$(dirname "$0")/../lib/utils.sh"

OFFLINE_SAFE=true

TEST_NAME="Batch Engine Install"
echo "=== Running $TEST_NAME ==="

SOURCE_PATH="$KB_SOURCE_PATH"
if [ -z "$SOURCE_PATH" ]; then
  log_warn "KB_SOURCE_PATH unset — cannot verify what a real install writes; skipping"
  echo "=== $TEST_NAME Skipped ==="
  exit 0
fi

PROJECT=$(setup_workspace "batch-engine-install")
cd "$PROJECT" || exit 1

log_info "Test 1: install writes the workflow engine and its agent layer"
run_pair install --source "$SOURCE_PATH" --offline .

assert_dir ".claude/workflows"
assert_dir ".claude/agents"

# The engine itself, plus the helpers the agents invoke. Since US-479 every script ships INSIDE
# the skill that runs it (a skill is portable as one folder): shipping a phase skill without its
# script produces a stage that dies at its first step.
assert_file ".claude/workflows/pair-implement-batch.js"
assert_file ".pair/adoption/tech/workflows/refinement.yaml"
assert_no_file ".claude/workflows/pair-refine-batch.js"
assert_no_file ".claude/workflows/pair-loop.js"
assert_file ".claude/skills/pair-workflow-contract-phase/scripts/ensure-contract.mjs"
for skill in red-spec red-verify implement-phase green-fix review-phase; do
  assert_file ".claude/skills/pair-workflow-${skill}/scripts/cycle-state.mjs"
done
assert_file ".claude/skills/pair-workflow-red-verify/scripts/red-snapshot.mjs"
assert_file ".claude/skills/pair-workflow-review-phase/scripts/red-snapshot.mjs"
assert_file ".claude/skills/pair-workflow-review-phase/scripts/pr-comment.mjs"
assert_file ".claude/skills/pair-workflow-green-fix/scripts/pr-comment.mjs"
# The retired stages must NOT land: a stale skill beside the live engine is a second policy.
for skill in remediation-plan red-seal p3-verify cycle-comments pr-phase; do
  assert_no_file ".claude/skills/pair-workflow-${skill}/SKILL.md"
done

# The DOTFILE. `pair-contracts/.gitignore` is what keeps the derived `*.contract.json` /
# `*.draft.json` out of an adopter's git; if the installer does not carry dotfiles, their first
# batch leaves untracked, un-ignored generated contracts behind and nothing above notices.
assert_file ".claude/workflows/pair-contracts/.gitignore"

# The dry-run suites are development artifacts (~127 KB, more than the engine itself) and are
# excluded from the registry. They must NOT land in the directory a workflow loader scans.
assert_no_file ".claude/workflows/pair-implement-batch.test.mjs"
assert_no_file ".claude/workflows/pair-refine-batch.test.mjs"
assert_no_file ".claude/workflows/pair-loop.test.mjs"
assert_no_file ".claude/workflows/pair-contracts/ensure-contract.test.mjs"
assert_no_file ".claude/workflows/pair-contracts/cycle-state.test.mjs"
assert_no_file ".claude/workflows/pair-contracts/pr-comment.test.mjs"

# The workflow the registry does NOT ship. It dispatches to a personal user-level skill that is
# in neither the dataset nor an adopter's install, so an adopter who received it would get a
# workflow whose agents are sent somewhere nobody has. Asserted here because the exclusion is
# by SOURCE-TREE placement, not by an `exclude` entry — nothing else proves it stayed out.
assert_no_file ".claude/workflows/pair-analyze-pr-batch.js"

# Every agent type the workflow spawns must have arrived with it.
for agent in pair-implementer pair-reviewer pair-contract-generator pair-fix-test-author pair-red-contract-verifier; do
  assert_file ".claude/agents/${agent}.md"
done
for agent in pair-remediation-planner pair-red-sealer pair-fix-verifier; do
  assert_no_file ".claude/agents/${agent}.md"
done

log_info "Test 2: the installed engine is the one that ships, not a stale copy"
# Byte-equality against the dataset is guarded in the unit suite; here the cheaper claim is
# that the installed file is the current contract — it names `cards`, the key #250 codes
# against. An older engine on disk would still pass the existence checks above.
assert_contains ".claude/workflows/pair-implement-batch.js" "cards"

log_info "Test 3: update keeps them (an overwrite registry must not drop the pair)"
run_pair update .
assert_file ".claude/workflows/pair-implement-batch.js"
assert_file ".claude/agents/pair-reviewer.md"

echo "=== $TEST_NAME Completed ==="
