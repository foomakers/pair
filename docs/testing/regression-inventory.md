# Regression test inventory

Baseline `e2dac9e3`, reconciled with `origin/main` at `46082716c` (#742, #701 and #710 merged) · [#756](https://github.com/foomakers/pair/issues/756) · [case ledger](regression-cases.csv)

Search the ledger by issue, owning package, observed behavior, or test name. Use the source line to find the case at the baseline. The condition and outcome describe what the witness checks. The evidence column records the earlier fault or the source of the regression classification when available.

The audit compared the runner's file and test lists with tracked sources. It used test declarations and bodies, review witness markers, leading and assertion comments, fix history, imported fixtures, the [#613 disposition report](../../test-audit/report.md), the [#621 filesystem inventory](../engineering/direct-fs-inventory.json), and the runner manifests. The ledger includes boundary controls attached to regressions. A file or case added by a fix commit is a candidate where the exact failure history is unclear.

One row can describe a parameterized declaration. `collected_title_matches` counts the collected names that matched its source title. A blank means no title match was measured. The trigger identifies the actual runner. The level describes the suite or special fixture boundary, so a file collected by Vitest can have an integration, conformance, or end-to-end level.

## Discovery at the baseline

| Runner and scope | Files | Collected cases |
| --- | ---: | ---: |
| Vitest · CLI | 270 | 3,947 |
| Vitest · website | 13 | 182 |
| Vitest · brand | 12 | 78 |
| Vitest · content operations | 52 | 696 |
| Vitest · dev tools | 52 | 966 |
| Vitest · knowledge hub | 92 | 7,040 |
| Vitest · workflows package | 47 | 708 |
| Playwright component · website | 5 | 28 |
| Playwright component · brand | 9 | 43 |
| Playwright end to end · website | 2 | 41 |
| Node · workflow contracts and shard planner | 58 | 3,149 |
| Node · dev scripts | 7 | 195 |
| Bash · packaged CLI smoke | 35 scenarios | 30 CI-safe and 5 local-only |

Run `pnpm -C <package-path> exec vitest list --json=<file>` for case names or add `--filesOnly` for file reconciliation. Run Playwright with the package script's config and grep options plus `--list`. The workflow runner selects the installed `.claude/workflows/` tree and runs the board suite in disjoint name shards when its checked hash matches. Its dataset sources are mirrors of the same obligations. The Knowledge Hub Vitest configuration excludes that dataset workflow tree. Its two red snapshot wrapper tests explicitly invoke nested Node fixtures, which are listed separately as witnesses.

The smoke runner enumerates `scripts/smoke-tests/scenarios/*.sh` locally and takes the CI names from [the smoke manifest](../../scripts/smoke-tests/lib/ci-tests.sh). All 35 files are executable and present, with one manifest disposition each. Packaging is a preflight for the ordinary scenarios. Review assertions within a scenario individually when several faults share a fixture.

## Exceptions and open obligations

- [#742](https://github.com/foomakers/pair/issues/742) is merged. The 64-entry exclusion manifest is removed, and the retained real-boundary cases run in `*.integration.test.ts` and `*.e2e.test.ts` (`pnpm --filter @pair/pair-cli test:integration` and `test:e2e`, part of `pnpm quality-gate` and the CI build job). See the [lane decision](../../.pair/adoption/decision-log/2026-12-01-cli-test-lanes-and-unit-isolation.md). The ledger keeps baseline paths. `final_path` and `final_status` record the outcome for each case: 1,335 unchanged, 125 moved (120 to an integration lane by #742, five replay moves) and 1,300 retired with their paths: 1,166 by #710's deletion of the old delivery cycle, 122 by #701, two by #742 T-6 (`host-recovery-cli.test.ts`, whose per-copy scripts #710 deleted; the module-lane `host-pm-recovery.test.ts` and its integration cases supersede the behavior) two by the replay move below and eight by the witness retirement (R1, f7966ab5f).
- [#613's three U6 quarantine entries](test-policy.config.json) still match test declarations. Their shared fixture order failures remain open coverage obligations. The three cases stay visible in the ledger with their skip status.
- Playwright's ordinary component scripts filter `@a11y-report`. The same configs with `--list --grep @a11y-report` collected 16 brand cases and two website cases. Their separate `a11y:report` package scripts produce report artifacts.
- The CLI smoke suite has five local-only scenarios. The manifest records their network, credentials, and published-artifact prerequisites. The release workflow's default-source attempt in the npm smoke script is a warning-only observation.
- The explicit Node commands `node --test qa/control-state-615.test.mjs` and `node --test scripts/smoke-tests/lib/run-card-omission.test.js` sit outside the configured workflow and dev-script paths. Both files still exist after #710. The `run-card-omission` probe fails two cases at the baseline and after rebase because its shared smoke scenario expects a legacy `Worktree root:` diagnostic. Its files are unchanged by #756, so the failure is a pre-existing gap and stays an open obligation for the #572 owner. #615's file is also unchanged.

When fixing a defect, update the row that identifies its owner and witness. When moving or retiring a witness, record the successor assertion or deletion change, and keep a controlled failure and passing control in the change evidence.

## Witness ownership

| Fault | Owner and retained witness | Boundary |
| --- | --- | --- |
| #407 bounded flattening misplaces a nested entry | [Naming transforms](../../packages/content-ops/src/ops/naming-transforms.test.ts) checks bounded path construction through the exported transform. [Copy transforms](../../packages/content-ops/src/ops/copy/copy-directory-transforms.test.ts) checks rejection of an over-depth entry and the nested backlink in the copy operation. | Ordinary content-ops Vitest. The path, copy rejection and rewritten link are separate outcomes. |
| #687 seal retry loses prior state or touches unrelated data | [Seal conformance](../../packages/knowledge-hub/src/conformance/red-snapshot-r5.test.ts) invokes the installed and dataset fixtures for retry, clean seal and dirty-directory refusal. | Knowledge Hub Vitest and the existing Git integration fixture. |
| #687 cleanup commits production edits staged by the user | [Publication conformance](../../packages/knowledge-hub/src/conformance/red-snapshot-push-regression.test.ts) invokes the function and CLI witnesses for both representations. The [whole-index probe](../../packages/knowledge-hub/src/conformance/fixtures/red-snapshot-whole-index-probe.mjs) exercises four clean and four faulted staged-index cases in copies. | Existing Git boundary. The whole-index change made all four targeted cases fail. The fixed script passed all four. |
| #550 packaged round-trip changes a link or a file | [Package round-trip scenario](../../scripts/smoke-tests/scenarios/package-roundtrip.sh) compares resolved link targets and installed files. The controlled package variants reach the same check through the [standalone replay](../../scripts/smoke-tests/regression/package-roundtrip.replay.sh). | Ordinary packaged CLI smoke and a standalone replay with a delegating CLI wrapper. |
| #550 reinstalled CLAUDE.md differs from AGENTS.md | The same smoke scenario checks the reinstalled file pair before the tree comparison. | Packaged CLI smoke. This has a different assertion from the link and extra-file cases. |

In the #550 replay, the clean case returned zero. A retargeted link to a different existing file, a changed line in the reinstalled CLAUDE.md, and a ZIP with an extra file each produced a nonzero scenario exit. The first and third variants regenerate the checksum so archive validation can reach the tree comparison. All three variants still have independent ledger entries.

## Standalone replay placement

Use `regression/<behavior>.replay.<ext>` beneath the owning package or runner directory. For example, the smoke runner owns `scripts/smoke-tests/regression/package-roundtrip.replay.sh`. The ordinary `package-roundtrip.sh` remains in `scenarios/`. The replay's scratch archive and fault-injecting CLI wrapper make it a separate invocation.

| Previous entry point | Current entry point and surviving assertion |
| --- | --- |
| `witnesses/package-roundtrip-mutation.sh` | `regression/package-roundtrip.replay.sh`. The `link` and `extra-file` modes require the tree comparison failure plus the affected path. The `claude` mode requires the file-pair comparison failure. The `none` mode requires the clean tree result. |
| `witnesses/package-roundtrip-claude.sh` | `regression/package-roundtrip.replay.sh claude`, which exercises the same CLAUDE.md comparison. |
| `witnesses/package-roundtrip-control.sh` | `regression/package-roundtrip.replay.sh none` and `regression/package-roundtrip.replay.sh extra-file`, which exercise the same clean and extra-file checks. |

Paths in the table are relative to `scripts/smoke-tests/`. The local smoke glob and the CI manifest each still select one `scenarios/package-roundtrip.sh`. The replay appears in neither discovery source. Its filename also falls outside default Vitest patterns and Node's workflow and dev-script selections. The older cycle and bundled control-state replays are reconciled in the ledger through `final_status`.

Before and after placement, discovery found 35 ordinary smoke scenarios, with 30 in CI and five local-only. The 10 retained standalone scripts are outside those sets and the Vitest and Node gate selections. The moved replay passed all four modes with scenario exit 0 for `none` and exit 1 with the expected diagnostic for each injected fault. The smoke runner's `runner-outcomes.sh` control also passed. It invokes the actual CI entry point with a fixture manifest and checks the success row, the failed scenario row, and the failing process exit.

## Run guide

| Class | Local reproduction | PR and main CI | Release or manual runs | Incident replay and failure owner |
| --- | --- | --- | --- | --- |
| Vitest modules and conformance | `pnpm -C <package-path> exec vitest run <file> -t '<case>'`. Use the ordinary package script for the full package. | [CI build](../../.github/workflows/ci.yml) runs `pnpm test`. The increment and pre-push gates run affected packages. | [Release](../../.github/workflows/release.yml) runs `pnpm quality-gate` before packaging. | The package owner runs the same filtered witness. The PR author investigates a CI failure and the release operator stops on release failure. |
| Workflow and developer script contracts | `pnpm workflows:test` or `pnpm dev-scripts:test`. For one workflow file, run `node --test <file>` from `.claude/workflows/`. For one dev script file, run from the root and supply its tracked path. | CI build runs both aggregate commands. | Both run through the release quality gate. | The script owner replays the named assertion or fixture. The PR author or release operator handles the red job. |
| Browser component and end-to-end | Use `pnpm test` for component suites or `pnpm --filter @pair/website e2e`. For one case, use the Playwright config and grep options from the package script. | CI build runs package component suites through `pnpm test` and runs website E2E separately. | Release repeats both. The `a11y:report` commands are manual and generate their own reports. | The site or brand owner reproduces the same browser case. The PR author or release operator handles the red job. |
| Packaged CLI smoke | `pnpm build`, then `pnpm smoke-tests --offline-only` for the offline-safe set. See the [manifest](../../scripts/smoke-tests/lib/ci-tests.sh) for local-only prerequisites. | CI's Linux and macOS smoke jobs use `run-all.sh --ci --cleanup`. The local-only cases require external systems or a published artifact. | Release's manual ZIP and npm TGZ smoke wrappers pass `--ci --offline-only` and propagate the suite exit. The npm default-source probe is warning-only. | The CLI owner reruns the named scenario with the matching artifact and source. The release operator investigates artifact failures. |
| Dedicated replay | Run `pnpm build` then `pnpm regression:replay` (modes `none`, `link`, `extra-file`, `claude`, each self-checking exit and diagnostic) or one `bash scripts/smoke-tests/regression/package-roundtrip.replay.sh <mode>` for #550. For #687 run `node packages/knowledge-hub/src/conformance/fixtures/red-snapshot-whole-index-probe.mjs` from the repository root. | The ordinary witness runs in its owning gate. The final PR gate runs the #550 replay once through `pnpm regression:replay`, which `pnpm quality-gate` and the CI build job both invoke. The #687 probe is part of its owning Vitest conformance suite. | `pnpm quality-gate` runs it before release packaging. Also run explicitly when investigating a matching release issue. | The witness owner runs the clean control and each matching fault mode. Unexpected exit or diagnostic means the replay or underlying assertion needs investigation. |
| Manual release validation | Follow the [critical path suite](../../qa/release-validation/README.md) using the release channel and artifact under investigation. | Manual cases need release artifacts, a deployment, or an interactive environment. | The release operator executes the applicable cases for the published channel. | The release operator records failures and involves the owner of the affected critical path. |

There is no scheduled regression replay. Despite its filename, [test-audit-nightly.yml](../../.github/workflows/test-audit-nightly.yml) is dispatch-only and runs the test audit. Test pruning remains manual under [#627](https://github.com/foomakers/pair/issues/627). [Performance Test CI](../../.github/workflows/performance-test-ci.yml) runs update-link tests and CLI coverage on selected PR paths or manual dispatch. It supplements the ordinary CI build job.

## Stage membership and timing (AC-6)

`regression:replay` is referenced only by `quality-gate` and the CI build job. `gate:increment`, the pre-commit hook, `gate:push` and `gate:review` do not run it, so each discovers zero standalone replays (verified from `package.json`). Push and review keep their differential scopes. The final gate discovers the replay's four modes once.

Measured on base `46082716c` (before) and head `af7f72710` (after), Node 24.15.0, pnpm 10.15.0, temporary worktrees. `regression:replay` is the only change to the `quality-gate` command between the two SHAs.

| Measure | Warm | Cold |
| --- | --- | --- |
| `pnpm regression:replay` alone, median of 3 | 141.9 s | 113.2 s (build 18.5 s) |
| `regression:replay` inside `quality-gate` | 313-322 s | n/a |
| `pnpm quality-gate` before (n=1) | 729.8 s | 1300.6 s |
| `pnpm quality-gate` after (n=1) | 1272.8 s | 1562.0 s |

The per-stage replay median (3 runs) is the reliable delta. The earlier standalone figure (55.1 s median of 3) was taken on a quiet host; 141.9 s warm and 113.2 s cold were taken at load 10-40, so the spread is host contention, not a change in the replay. Quiet-host reference: 55.1 s. AC-6 (#762) replaces the #756 waiver: matched base/final samples by test type and gate are in "AC-6 measurement by test type and gate (#762)" below. `gate:increment`, pre-commit, `gate:push` and `gate:review` run zero replays, so their delta is zero.

Replays in the final gate: `package-roundtrip.replay.sh` (4 modes) and `packaged-control-state-build-tree.replay.mjs` (#615, moved by 9c990ad3f).

Retired (AC-4), not gated: the six `scripts/smoke-tests/witnesses/` scripts failed at HEAD (packaging fixture needs a removed `.claude/agents`; `run-card.sh` no longer has the 4b-3/4b-5 cases and rejects `--pr`/`--watch`). Successors: #615 resolver target order and bundle precedence → `apps/pair-cli/src/commands/run/control-state-distribution.integration.test.ts` (and the gated build-tree replay); #543 engine-missing refusal → `resolve-engine.test.ts`; #572/#576 `--watch` → removed by #701, rejected in `legacy-removal-701.test.ts`. Ledger rows read `retired`. No retained replay is left ungated.

Controls: clean `none` mode exits 0, and the three fault modes each pass only on the expected failure and diagnostic. Forcing the expected exit to a wrong value turned `pnpm regression:replay` red (exit 1), and the unmodified script passes (exit 0).

## Consolidation by lowest reliable level (#762)

Baseline `1b1c81288` (after #742, #756). Method: copy every `*.integration.test.ts` of `@pair/pair-cli` to a module-lane name and run it under the unit boundary guard; a case that passes uses no real subprocess, fs write or network call. Test ID = file + full case name, unchanged by a move (moves are verbatim; only the file and, for `#752`, the `delivery.yaml` read changed: `?raw` import instead of `disk.readFileSync`). Trigger of every row: `pnpm --filter @pair/pair-cli test` (module), `test:integration`, `test:e2e`, all in `quality-gate`.

### Moved to the module lane (after = 133 cases in 2 files)

| Cluster | Cases | From -> to | Behavior and failure mode | Why it is lower-level |
| --- | --- | --- | --- | --- |
| `workflow-host`: card state, held cards, autonomy, linear run, validation, skill options, headless steps, session continuation, resume, loops, run directory, refusals, resolution, quick, batch approvals, F17 telemetry recovery, #761 verbose | 102 | `workflow-host.integration` -> `workflow-host.test` | Host routing, state, exit codes; wrong transition or exit code | Fakes and in-memory fs only |
| `workflow-host`: `#737` no-supervisor escalation, `#704 F19` opencode/claude effort, `telemetry, switched by flag` (9 cases incl. F3/F8), `#752` delivery contract (6) | 18 | same | Escalation kept; effort recorded only when the launcher can send it; telemetry written/absent per flag; alignment refs, SHAs, malformed envelopes stop before approval | In-memory fs, fake launcher; guard passes. `#752` reads the adopted `delivery.yaml`: the shipped file is the contract under test, now via `?raw` |
| `spawn`: `buildEngineArgs` (4 + codex channel 1), engine env `pi/opencode/codex` (3), `resolveIdleTimeout` (5) | 13 | `spawn.integration` -> `spawn.test` (new) | argv shape, no shell string, no merge command, idle-timeout precedence | Pure functions and constants |

### Retained, by file (guard probe: passes/total)

| Cluster | Cases | Disposition | Failure mode only this level shows |
| --- | --- | --- | --- |
| `workflow-host.integration` | 81 | retained | Codex/pi/OpenCode stream finalization (real `spawn`), F5 umask/modes (real `mkdtemp`, `chmod`), F18, #740 real bridge, sockets |
| `spawn.integration` | 23 | retained | Real child process: exit/stdin/idle/stall/SIGTERM semantics, codex home |
| `spawn-transport` (37), `spawn-idle-guards` (5), `spawn-reap` (3), `spawn-codex-home-relative` (5), `interrupt-group` (5), `workflow-process-ownership` (1) | 56 | retained, 0 pass guard | Process groups, pipes, reaping |
| `workflow-configuration` (65), `workflow-refinement` (118), `host-pm-recovery` (16), `workflow-include*` (12), `workflow-gate-registry-cells` (4), `workflow-fanout-703` (3), `workflow-discovery-703` (1), `workflow-parallel-705` (1), `workflow-project-kinds` (7), `workflow-quick-shipped` (2), `workflow-review-blocking` (2), `skill-probe` (1) | 0 of 232 pass guard | retained | Real on-disk project fixtures (`mkdtemp` in setup) or process wiring; lowering needs an in-memory fixture rewrite, which would change what each fixture proves. |
| `card-lock` (13), `run-lock` (7), `card-board` (3), `card-read-pm-agnostic` (5) | 28 | retained, 0 pass guard | Real lock files, PID liveness, board files |
| `registry/atomic-target-race` (21), `symlink-race` (8) | 29 | retained, 0 pass guard | Real concurrent writers, symlink races |
| `registry/atomic-target` | 26 (24 pass guard) | retained | Pass the guard but read the packaged tree; those reads are the boundary under test |
| `workflow-validate` | 24 (23 pass guard) | retained | Read the real repository workflows; the adopted files are the fault under test |
| `control-state-distribution` | 9 (9 pass guard) | retained | Reads the packaged tree |
| `install/workflow-session` (15), `kb-info` (10), `kb-verify` (4), `package/*` (8), `tokens/*` (18), `cli.epipe` (2), `kb-manager/git-clone` (2) | 59 | retained, 0 pass guard | Real fs, zip, pipes, git |
| `cli.e2e` | 3 | retained (e2e lane) | Built CLI binary |
| `apps/website/e2e` (`docs` 33, `landing` 8) | 41 | out of scope for the unit guard: real browser against the built site | Rendering, routing, links; no lower-level owner |
| `scripts/smoke-tests` (`scenarios`, `regression`, `run-all.sh`) | shell scenarios | out of scope: run the packed tarball in a clean dir (`gate:release`, `regression:replay`) | Packaging and install; the artifact is the boundary |

Residual clusters are closed, not deferred: each is either guard-failing (real boundary is the fault) or reads the real tree/repo (the read is the fault).

Overlap match (AC-1, AC-3), measured on head: every retained case title (567 integration cases, 46 files) normalized (case, whitespace) and matched against the 2217 module-lane titles and the 3 `cli.e2e` titles. Exact title overlap: 0 for every retained cluster, against both lanes. Website e2e (41) and smoke scenarios run a browser / the packed tarball: a different artifact, no lower-level owner, so no overlap by construction. Repeated deterministic permutations inside the retained lane: none to remove. The only repeated titles are `atomic-target` `swaps a target in place...` (1 body under `describe.each(['darwin','linux'])`, one case per platform, already parameterized) and `returns 1 for invalid zip` (`kb-info` vs `kb-verify`, two different commands). Method limit: title match, not semantic match; a same-behavior case under a different title is not detected. No case removed: consolidation is a move down. Case count unchanged: 201 = 120 + 81 for `workflow-host`; 36 = 13 + 23 for `spawn`.

### Fault and control (AC-4)

Moves are verbatim, so the control is that the moved cases still discriminate and that the lane property holds:

| Cluster | Fault injected | Result | Restored |
| --- | --- | --- | --- |
| Host in-memory (102) | `autonomous: false` at `workflow-host.ts:536` | both `always autonomous (AC-12)` cases fail | all pass |
| Host telemetry, F19, F17 (18 + recovery) | `telemetryOf`: `=== true` -> `!== true` (`workflow-host.ts:1768`) | 19 failures: telemetry flag cases, both moved F19 cases, F17, #723 F6 | all pass |
| `spawn` (13) | `DEFAULT_IDLE_TIMEOUT_SECONDS` 1800 -> 1801 | 1 failure (`the default is 30 minutes`) | all pass |
| Lane property (every moved case) | real `fs.mkdtempSync` added to a moved case | module lane fails: `Module-lane test used a real boundary (fs.mkdtempSync)` | removed |

Not injected per cluster for the remaining 100 or so host cases: verbatim move, same assertions, covered by the first row plus the lane control.

Ledger: the `workflow-host` rows point to `workflow-host.test.ts`; `spawn` has a new module owner `spawn.test.ts`.

Gates (AC-5): module files run in `pnpm --filter @pair/pair-cli test` (increment, pre-commit, push, final gate); retained files run in `test:integration` and `test:e2e` (final gate, `quality-gate`). `regression:replay`, smoke tests and website e2e are untouched and stay at the final/release gate.

### Counts and timing by test type (AC-6)

Same host, node v24.15.0, `@pair/pair-cli`, `vitest run` wall clock (`Duration`), 3 runs each, run back to back in one session. Before = baseline `1b1c81288` (fresh worktree, `pnpm install --offline`, `pnpm turbo run build --filter=@pair/pair-cli...`; all baseline runs green); after = this PR head, all green. Case totals are collected cases (all passed).

| Lane / gate | Cases before | Cases after | Delta cases | Runs before (s) | Runs after (s) | Median before | Median after | Delta |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| module (`test`) | 2064 | 2217 | +153 | 14.51, 21.41, 21.11 | 27.53, 32.75, 21.17 | 21.11 s | 27.53 s | +6.42 s (+30.4%) |
| integration (`test:integration`) | 688 | 567 | -121 | 66.43, 57.48, 80.30 | 65.15, 50.33, 62.83 | 66.43 s | 62.83 s | -3.60 s (-5.4%) |
| e2e (`test:e2e`) | 3 | 3 | 0 | 5.24, 5.76, 3.60 | 2.33, 2.26, 2.42 | 5.24 s | 2.33 s | -2.91 s (noise: 3 cases, 0.1-0.3 s of test time) |

Reading:

- Case deltas include the merges of `main` into the branch (#740 suite and kind message): the PR moves 133 cases (102 + 18 + 13), so module +153 = +133 moved +20 from main, integration -121 = -133 moved +12 from main (derived, not counted per file).
- Host was loaded during this session (earlier clean runs: module 11-12 s, integration 41-45 s), so absolute times are higher than before and run-to-run spread is wide (module 14.5-21.4 s before, 21.2-32.8 s after; integration 57-80 s before). Medians are matched and green on both sides; deltas stay within spread, no gain claimed.
- Net effect: integration lane -5.4% (within spread); module lane +30% (the 133 moved cases plus 20 from main now run at every increment/push instead of only at the final gate, on a loaded host).
- `workflow-host` file alone, integration: 201 -> 81 cases; `workflow-host.test.ts` alone: 120 cases.
- Remaining slow retained cases (integration, head, one run): `package/round-trip` "survives install -> package -> kb-verify -> install --source" 11.2 s; real-SIGTERM/SIGKILL idle-expiry cases at about 6.0 s each (`spawn-reap` x3, `spawn-idle-guards` AC3, `spawn.integration` x2) and `spawn-transport` "idle timeout reaps resistant leader and ready descendant" 5.4 s. They wait real time for process reaping; the process boundary is the behavior under test, so they stay. Slowest files by summed case time: `install/workflow-session` 38.6 s, `spawn.integration` 23.5 s, `spawn-reap` 18.1 s, `workflow-refinement` 16.0 s, `workflow-host.integration` 15.0 s.
- Per gate: module runs in `pnpm --filter @pair/pair-cli test` (increment, pre-commit, push, final gate); integration and e2e only at the final gate (`quality-gate`). Not measured: `regression:replay`, smoke tests, website e2e, other turbo gates (tests only changed), coverage delta, mutation (`mutation: not measured`).

### AC-6 measurement by test type and gate (#762)

Base `1b1c81288` (after #742, #756) vs final `ca043a268` (origin/main, includes #789). Two clean detached worktrees, `pnpm install --frozen-lockfile`, `pnpm turbo run build --filter=@pair/pair-cli...` before sampling. Same host (10 cores), node v24.15.0, samples alternate base/final. **The host was shared and noisy** (load 1.3-6.3 before samples): raw samples and medians are reported, n=3 except `gate:pr`, `smoke-tests`, website e2e (n=1, minutes each). Times are wall clock of the whole command (includes pnpm/turbo/vitest startup); vitest-only `Duration` where captured is quoted below. Outliers kept in the samples, not dropped (unit base 206.3 s: a host stall, 8x the other two).

#### By test type

| Measure | Base samples (s) | Final samples (s) | Median base (s) | Median final (s) | Delta | Load (1 min) before each sample, base then final | Exit |
|---|---|---|---|---|---|---|---|
| `unit` | 23.1, 25.8, 206.3 | 34.7, 23.9, 25.0 | 25.8 | 25.0 | -0.9 s (-3.4%) | 3.49 5.92 6.19 3.88 5.38 3.86 | ok |
| `integration` | 62.4, 54.4, 54.4 | 61.6, 53.3, 54.5 | 54.4 | 54.5 | +0.2 s (0.3%) | 3.93 4.28 4.79 3.46 4.35 4.81 | ok |
| `e2e-cli` | 2.6, 2.5, 2.5 | 2.6, 2.5, 2.5 | 2.5 | 2.5 | -0.0 s (-0.2%) | 4.02 3.86 3.79 3.86 3.79 3.81 | ok |
| `replay` | 99.9, 99.5, 103.8 | 100.6, 102.2, 103.0 | 99.9 | 102.2 | +2.3 s (2.3%) | 3.81 5.35 3.67 3.92 5.06 3.17 | ok |
| `website-e2e` | 46.0 | 46.4 | 46.0 | 46.4 | +0.4 s (0.9%) | 2.60 3.73 | ok |
| `smoke-tests` | 314.0 | 214.3 | 314.0 | 214.3 | -99.8 s (-31.8%) | 2.14 3.37 | ok |

Commands: `pnpm --filter @pair/pair-cli test` (unit/module), `test:integration`, `test:e2e` (3 CLI cases), `pnpm regression:replay` (standalone NRT), `pnpm e2e` (website, 41 cases), `pnpm smoke-tests` (n=1, 1 sample each; scenarios on the packed tarball).

Collected cases (all passed): unit 2064 -> 2217 (+153), integration 688 -> 567 (-121), e2e-cli 3 -> 3, website e2e 41 -> 41, replay 4 modes + 1 build-tree script -> same. Vitest-only `Duration` (3 samples each, from logs): unit 11.2-17.4 s, integration 40.9-46.4 s (base) vs 41.3-46.0 s (final), e2e-cli 1.6-1.7 s both; the rest of the wall time is pnpm/vitest startup, not tests.

Reading: integration -121 cases moved down; wall median +0.2 s (+0.3%), within spread, no gain claimed. Unit +153 cases cost -0.9 s (-3.4%) on medians but the 3 samples overlap (23.1-34.7 s excluding the stall): no measurable cost. Replay +2.3 s (+2.3%), spread 3.9 s: unchanged, as expected (untouched). Website e2e and e2e-cli unchanged.

#### By gate

| Measure | Base samples (s) | Final samples (s) | Median base (s) | Median final (s) | Delta | Load (1 min) before each sample, base then final | Exit |
|---|---|---|---|---|---|---|---|
| `precommit-tscheck` | 33.4, 2.6, 2.4 | 33.0, 2.5, 2.4 | 2.6 | 2.5 | -0.1 s (-3.2%) | 3.65 4.27 5.04 3.27 5.04 5.92 | ok |
| `precommit-docs` | 3.5, 2.3, 2.3 | 4.0, 2.3, 2.3 | 2.3 | 2.3 | +0.0 s (0.2%) | 5.92 5.48 5.21 5.53 5.48 5.21 | ok |
| `gate:increment cold` | 182.5, 183.6, 188.8 | 46.0, 42.0, 45.1 | 183.6 | 45.1 | -138.5 s (-75.4%) | 5.19 2.97 4.66 3.40 5.21 4.29 | ok |
| `gate:increment warm` | 203.1, 31.3, 208.1 | 210.2, 30.0, 27.4 | 203.1 | 30.0 | -173.1 s (-85.2%) | 3.73 1.47 1.99 1.73 1.33 1.72 | ok |
| `gate:review/push cold` | 149.3, 146.0, 163.7 | 18.9, 19.0, 21.1 | 149.3 | 19.0 | -130.3 s (-87.3%) | 2.45 4.56 5.53 5.16 5.18 5.51 | ok |
| `gate:review/push warm` | 151.0, 145.9, 144.1 | 18.5, 18.0, 18.0 | 145.9 | 18.0 | -127.9 s (-87.6%) | 4.82 4.72 4.42 5.46 5.13 6.33 | ok |
| `gate:pr` | 870.2 | 878.9 | 870.2 | 878.9 | +8.7 s (1.0%) | 3.29 3.00 | ok |

- Pre-commit hook commands timed directly (`pnpm ts:check`, `pnpm docs:staleness`; the hook runs each only when matching files are staged). `ts:check` first sample is a turbo cache miss (33 s), the rest hits; deltas are noise.
- `gate:increment` (`turbo run test lint --filter=[HEAD~1]` + `prettier:check`), cold = `.turbo` and `node_modules/.cache/turbo` removed before each sample, warm = no clearing. `gate:review` and `gate:push` run the same body (`PAIR_PUSH_BASE=HEAD~1` set explicitly, `turbo run ts:check test:push lint`, `css:check`, plus `skills:conformance` and `docs:staleness` for review): sampled once as `gate:review/push`; the hook runs `gate:push`. Warm turbo does not cache `test:push`, so cold and warm barely differ there.
- **The increment/review deltas (-75% to -88%) are a scope artifact, not a speedup.** `HEAD~1` of base is #756 (many packages changed, so many packages' tests run); `HEAD~1` of final is #789 (pair-cli plus mirrors only). Comparable changed-file scope is impossible with two different commits; read these rows as "cost of the last merged change", not as a regression/improvement. Warm increment samples 203.1 and 208.1 s (base) and 210.2 s (final, sample 1) are turbo cache misses in the first warm pass.
- `gate:pr` (`pnpm quality-gate`, cold turbo cache, n=1 per side, load 3.0-3.3): 870.2 s base vs 878.9 s final, +8.7 s (+1.0%), both exit 0. Single sample on a shared host: the 1% delta is inside noise. It runs the standalone NRT once (`regression:replay`, ~100 s) per #756; earlier stages run it zero times.
- `gate:release` (`smoke-tests` + website `e2e`): not run as a combined gate; its two parts were timed separately above (n=1): smoke 314.0 s vs 214.3 s (-31.8%, single samples; base ran under load 2.1, final 3.4, so the difference is not attributed to the change), website e2e 46.0 vs 46.4 s.
- Test execution vs overhead: only vitest lanes expose `Duration` (above). Turbo gates (`gate:increment`, `gate:pr`) do not split build/lint/test in a stable way here; not separated. Coverage and mutation: not measured.

#### Duplicates eliminated and cost

- Duplicate high-level cases removed: **0**. Deterministic cases moved down: **115** (net integration to module move; case counts and test IDs unchanged, moves verbatim). The #762 tables above detail the 133 cases moved, incl. those merged from main.
- Cost increases: the moved cases now run in the module lane at every increment/push/gate instead of only in the final gate (unit +153 cases incl. 20 from main). Measured cost: within noise on medians (above). Integration lane drops 121 cases with wall median unchanged (+0.3%), because the dominant cost is the retained real-process cases.
- Remaining slowest cases/files (single run at final, from the #762 run above; not re-measured per sample):
  - integration cases: `package/round-trip` "survives install -> package -> kb-verify -> install --source" 11.2 s; `spawn-reap` x3 about 6.0 s each; `spawn-idle-guards` AC3 about 6.0 s; `spawn.integration` idle-expiry x2 about 6.0 s; `spawn-transport` "idle timeout reaps resistant leader and ready descendant" 5.4 s. They wait real time for SIGTERM/SIGKILL reaping: the boundary is the fault.
  - integration files: `install/workflow-session` 38.6 s, `spawn.integration` 23.5 s, `spawn-reap` 18.1 s, `workflow-refinement` 16.0 s, `workflow-host.integration` 15.0 s.
  - unit lane: not profiled per file (whole lane 11-17 s of tests). e2e-cli: 3 cases, 0.1 s of tests. Replay: `package-roundtrip.replay.sh` x4 modes plus build-tree script (about 100 s wall, packs and installs the tarball). Website e2e: `docs.e2e.test.ts` "no circular prev/next footer links on any docs page" 6.5 s, "search: on a slow CPU the shortcut still opens the dialog" 4.2 s.
- Prerequisite-resolved candidates keep their witnesses (see the #756 ledger rows and the `retired` successors listed above).
