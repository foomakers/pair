#!/usr/bin/env bash
# Exercise the packaged workflow entry with an installed adapter and no network.
OFFLINE_SAFE=true

source "$(dirname "$0")/../lib/utils.sh"
ensure_tmp_dir
WORK="$(setup_workspace "run-card")"
MAIN="$WORK/main"
STUB="$WORK/bin"
ADOPTION="$MAIN/.pair/adoption"
CARDS="$ADOPTION/product/backlog/03-user-stories/not-started"
SKILLS="$MAIN/.claude/skills"
mkdir -p "$CARDS" "$ADOPTION/tech/workflows" "$STUB" "$SKILLS/pair-process-implement"
cp -R "$REPO_ROOT/.claude/skills/pair-capability-workflow" "$SKILLS/"
git -C "$MAIN" init -q -b main
git -C "$MAIN" -c user.name=Smoke -c user.email=smoke@example.test commit -q --allow-empty -m init

printf '%s\n' '- `pm-tool`: `filesystem`' > "$ADOPTION/tech/way-of-working.md"
printf '%s\n' '# Ready story' '' '**Status**: Ready' > "$CARDS/12.md"
printf '%s\n' '---' 'name: pair-process-implement' '---' > "$SKILLS/pair-process-implement/SKILL.md"
cat > "$ADOPTION/tech/workflows/smoke.yaml" <<'YAML'
version: 1
name: smoke
steps:
  implement: { kind: implement }
YAML
printf '#!/usr/bin/env bash\ntouch "$PAIR_SMOKE_ENGINE_LOG"\nexit 1\n' > "$STUB/claude"
chmod +x "$STUB/claude"
export PATH="$STUB:$PATH"
export PAIR_SMOKE_ENGINE_LOG="$WORK/engine.log"

cd "$MAIN" || exit 1
run_pair run smoke --card 12 --engine claude --dry-run || exit 1
assert_output_contains "Dry run:" || exit 1
if run_pair run --card 12 --pr 4; then
  log_fail "retired --pr was accepted"
  exit 1
fi
assert_output_contains "review-fix" || exit 1
if [ -e "$PAIR_SMOKE_ENGINE_LOG" ]; then
  log_fail "the engine was launched"
  exit 1
fi
