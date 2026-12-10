# Decision: The smoke suite's CI-safe list runs pre-merge, and "cannot run" is its own outcome

## Date

2026-08-11

## Status

Active

## Category

Convention Adoption

## Context

`scripts/smoke-tests/run-all.sh --ci` was invoked by **no** GitHub workflow (`release.yml` ran the two release-artifact smoke scripts, not the suite), so every real-CLI guarantee the suite encodes — `assert_pinned_bug` (#391) included — fired only when a human typed `pnpm smoke-tests`. Three unchecked claims resulted:

1. `scenarios/coverage-gate.sh` was committed mode `100644` (PR #368, story #282) and never ran; the runner reported the `Permission denied` as a plain `FAIL`, indistinguishable from an assertion failure.
2. Once runnable, it held two stale assertions predating the coverage ratchet's move (#372, PR #405) to the transient `git -c remote.origin.fetch=…`: it asserted the opposite of the decided behaviour.
3. `default-resolution.sh` declared `OFFLINE_SAFE=false` while sitting in `CI_TESTS`.

Cost was the only argument for a nightly. Measured in CI (run [31538360697](https://github.com/foomakers/pair/actions/runs/31538360697), job 93934813269, 2026-08-11): **1m53s** end-to-end for the 18-scenario list — install 10s, CLI+deps build 6s, suite 1m28s — against **3m59s** for `build` in the same run.

## Decision

**The CI-safe list runs on every pull request, in a parallel `smoke` job, and a scenario that cannot run says so.**

- **Pre-merge, not nightly.** A parallel `smoke` job in `ci.yml` builds the CLI and its workspace deps (`pnpm turbo build --filter=@pair/pair-cli...` — the filtered `pnpm build` bypasses turbo's `dependsOn` graph and leaves `@pair/content-ops` unbuilt) and runs `run-all.sh --ci --cleanup` as its own status check: ~47% of the critical-path job, so runner time and **zero wall-clock**. The measured duration and the **revisit threshold** — smoke exceeding ~75% of `build` in the same run, i.e. ~3m00s today, roughly +1m05s of headroom ⇒ scope the list or move to a schedule, deliberately — are recorded next to the job, in the workflow.
- **Four outcomes, not two.** `PASS` / `FAIL` / `NOT EXECUTABLE` / `MISSING`. `NOT EXECUTABLE` and `MISSING` both mean *the scenario never ran*, with different remedies; neither is an assertion failure. The state is decided by `scenario_state` (`lib/utils.sh`) **before** execution — one function for the runner and for the tests asserting this behaviour. The `NOT EXECUTABLE` line names the file, its mode, and the **commit-level** fix.
- **The mode guard reads the git INDEX, not the filesystem.** `packages/dev-tools/src/quality-gates/smoke-scenario-modes.ts` asserts that every `*.sh` file directly in `scenarios/` — the runner's own glob — and the runner itself is **staged** `100755`, from `git ls-files -s -z` (`-z`, so a non-ASCII path is not C-quoted into a remedy that matches no file). Index, not `HEAD`: it catches a `chmod +x` never `git add`-ed one push earlier, and on a clean CI checkout index and `HEAD` are the same tree. Per the gate-tooling ADL (2026-07-13) the logic is a tested module with a thin CLI.
- **Its enforcement point is the gate chain, not its own unit test.** `smoke-modes:check` (package) → `pnpm smoke-modes:check` (root) → the root `quality-gate` the pre-push hook runs, plus a dedicated step in the CI `build` job. The unit test inside `pnpm test` enforces nothing here: `test` is a cacheable turbo task whose input set is entirely inside `@pair/dev-tools` (`globalDependencies` covers only `.gitignore` and the two formatter tool dirs), so a `scenarios/new-thing.sh` added mode 644 with nothing touched in that package replays a cached PASS and the guard never executes. CI escapes this only because no remote cache is configured — not a guarantee. General rule (way-of-working, Quality Gates): a guard over repo-wide state needs a root gate step, as `hygiene:check` / `docs:staleness` / `skills:conformance` already do.
- **Nothing is auto-corrected.** No `chmod` in the runner, none in the workflow, no commit from CI — consistent with the check-only pre-push ADL (2026-07-31). A gate that repairs the tree it is judging stops being evidence about the commit.
- **`CI_TESTS` is a rule with recorded exceptions.** The list moves to `scripts/smoke-tests/lib/ci-tests.sh`, one copy, sourced by the runner. The rule is **enforced**, opt-**out**: **a scenario runs in CI unless it declares `OFFLINE_SAFE=false` on its own line** — `is_offline_safe` and `runner-outcomes.sh` both match `^OFFLINE_SAFE=`, so no declaration (or a commented one) means offline-safe. (Not "CI runs every scenario that declares `OFFLINE_SAFE=true`": stricter than the code, and several scenarios declare nothing.) Pulling an offline-safe scenario out needs a tracking issue in its reason (the flakiness escape hatch — removal is allowed, silent removal is not). `scenarios/runner-outcomes.sh` enforces it: every scenario is in `CI_TESTS` or in `CI_EXCLUDED` **with a reason**, no listed name is a phantom, no offline-unsafe scenario is in the CI list, and CI never chmods.

Membership changes that follow from the rule: `registry-exclude.sh` (measured 0.8s) and `no-dataset-in-artifacts.sh` (measured 12s) join the CI list — both offline-safe, previously excluded for no recorded reason; `default-resolution.sh` leaves it, since it clears the KB cache to force a download from GitHub releases (it still runs in the full local suite). `runner-outcomes.sh` is new.

## Consequences

- A pinned-bug flip in a CI-listed scenario turns the **PR** red, with `PINNED BUG APPEARS FIXED` in the job log. `assert_pinned_bug` (reach note in `lib/utils.sh`) is a CI guarantee inside the list, a manual gate outside it.
- A scenario staged without `+x` fails the pre-push gate and the `build` job's `smoke-modes:check` step (both uncacheable), and is reported as `NOT EXECUTABLE` rather than `FAIL` if it reaches the runner. Both messages name the same `chmod +x <path> && git update-index --chmod=+x <path>` remedy, on one repo-relative path.
- The `smoke` status **context is declared, not required**: like `pair-review`, `pair-explicit-approval` and #413's `format`, it blocks nothing until branch protection is written — a human step needing admin scope. A known, deliberate gap.
- Scenarios excluded from CI (the three download-dependent ones) keep their guarantees **manual**, and the recorded reason says so. `release.yml` exercises the download path post-release through `smoke-test-npm-artifact.sh`, whose "Test B" runs `pair install` with no `--source` against the real published artifact but **warns** instead of failing — evidence, not a gate. The no-`--source` resolution fallback that `default-resolution.sh` asserts therefore remains a manual guarantee (`pnpm smoke-tests`) until Test B is made fatal in the post-release run.
- Ordering: #414 rewrites the ignore mechanism `format-ignore-delegation.sh` (a CI-listed scenario) asserts. With this story merged first, that breakage shows as a red check on #414's own PR.

## Alternatives Considered

- **Nightly / scheduled run.** Rejected on measurement: the only argument was cost, and it reports a failure (a pinned-bug flip included) up to 24h late, on `main`, detached from the PR that caused it.
- **A filesystem `test -x` guard.** Rejected: it passes on a checkout that carries the bit while the tracked mode stays `644` — exactly the regression to catch — and on platforms whose filesystem does not carry the bit at all. The mode is a property of what git tracks.
- **Auto-`chmod` in CI (or in the runner).** Rejected: it turns a broken commit into a green run on one machine (see "Nothing is auto-corrected"); reporting the mode plus the exact command keeps the fix a deliberate, reviewable commit.
- **Just `chmod +x coverage-gate.sh`.** Rejected as the whole fix: without the distinct outcome and the commit-level guard, the next scenario added without `+x` repeats the story.
- **Keeping `CI_TESTS` inline in `run-all.sh`.** Rejected: it is the shape that let membership drift without reasons. One sourced list, audited by a scenario, makes "excluded" a recorded decision.

## References

- Story #400 · related: #391 / #279 (`assert_pinned_bug`), #414 (ordering)
- ADL [2026-07-13-gate-tooling-code-in-tested-modules.md](./2026-07-13-gate-tooling-code-in-tested-modules.md) — gate logic in a tested module; script/CLI surfaces verified by smoke test
- ADL [2026-07-31-pre-push-gate-is-check-only.md](./2026-07-31-pre-push-gate-is-check-only.md) — a gate reports, it never writes
- `.github/workflows/ci.yml` (`smoke` job) · `scripts/smoke-tests/lib/ci-tests.sh` · `scripts/smoke-tests/scenarios/runner-outcomes.sh` · `packages/dev-tools/src/quality-gates/smoke-scenario-modes.ts`
