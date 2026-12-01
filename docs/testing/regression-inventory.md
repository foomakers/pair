[Input Router] Notes on /Users/gianlucacarucci5/projects/pair-worktrees/pair/756/docs/testing/regression-inventory.md. Haiku (a helper model) read this file for this task and wrote these notes.
Text file, 99 lines. Haiku read all 99 lines. Refs like L120-L140 are line numbers in the real file.

**Needed for the task**

- **AC-6 timing (R2), L82-L95.** This is the section to replace.
  - L86 gives the header: Node 24.15.0, pnpm 10.15.0, built tree, "turbo cache warm (cold not measured)". Cold runs are missing.
  - L88-L91 is the table. Before is one run (361.2 s). After is derived: 361.2 + 55.1 = 416.3 s, delta +55.1 s, +15.3%. Only the standalone `regression:replay` was measured, over 3 runs (55.1, 55.1, 54.7 s; median 55.1 s).
  - L93 says "After" is derived and the other stages' zero delta is "by construction". Both need measured replacements or removal.
  - L84 is the stage-membership claim (`gate:increment`, pre-commit, `gate:push`, `gate:review` run zero replays, verified from `package.json`). Keep or re-verify.
  - L95 lists the replays in the final gate: `package-roundtrip.replay.sh` (4 modes) and `packaged-control-state-build-tree.replay.mjs` (#615).
- **Retire rule (R3), L9 and L35.**
  - L9: every row with `final_status` beginning `retired` (1,300 rows) has trigger `retired`. Totals: 1,335 unchanged, 125 moved, 1,300 retired, 2,760 rows.
  - L35: the retired split is 1,166 (#710) + 122 (#701) + 2 (#742 T-6, `host-recovery-cli.test.ts`) + 2 (replay move) + 8 (witness retirement, R1, f7966ab5f) = 1,300. Moved is 120 + 5 = 125. Both sum correctly.
  - L9 already states the rule. The CSV (`regression-cases.csv`, linked at L3) is what must be checked against it.
- **PR link.** The doc is linked from L3 (ledger and baseline `e2dac9e3`, reconciled to `origin/main` `46082716c`). The PR body should point to `docs/testing/regression-inventory.md`.
- **Lint and markdown checks.** Nothing in this file names the repo's markdown lint command. Look in `package.json`. The file uses plain pipe tables and no em dashes beyond what is present.

**Other content (for reference)**

- **Header and ledger usage, L1-L9.** L5 explains the search and source-line columns. L7 lists audit sources (#613 report, #621 inventory, runner manifests). L9 also covers `collected_title_matches`.
- **Discovery, L11-L31.** Table at L13-L27. Vitest totals by scope (CLI 270 files / 3,947 cases; knowledge hub 92 / 7,040). Playwright, Node, and Bash smoke (35 scenarios: 30 CI, 5 local-only). L29 covers dataset workflow shards. L31 covers the smoke manifest at `scripts/smoke-tests/lib/ci-tests.sh`.
- **Exceptions, L33-L41.**
  - L35: #742 merged; lane commands `test:integration` and `test:e2e`.
  - L36: #613's three U6 quarantine entries remain open.
  - L37: `@a11y-report` cases (16 brand, 2 website).
  - L38: five local-only smoke scenarios; npm default-source probe is warning-only.
  - L39: `node --test qa/control-state-615.test.mjs` and `run-card-omission.test.js`. The second fails two cases with a legacy `Worktree root:` expectation, a pre-existing gap for the #572 owner.
  - L41: update rule for fixes and moves.
- **Witness ownership, L43-L53.** Table at L45-L51 (#407, #687 ×2, #550 ×2). L53 describes the three #550 replay variants (clean returns 0; link, claude, and extra-file each exit nonzero).
- **Replay placement, L55-L67.** Convention `regression/<behavior>.replay.<ext>` (L57). Old-to-new entry-point table at L59-L63. L65 says the replay is outside the default Vitest and Node selections. L67: 35 scenarios before and after; `runner-outcomes.sh` control passed.
- **Run guide, L69-L80.** Table at L71-L78 with columns for local, PR/main CI, release, and owner. L77 covers `pnpm regression:replay`, modes `none`, `link`, `extra-file`, `claude`, and the #687 probe. L79-L80: no scheduled replay; `test-audit-nightly.yml` is dispatch-only; pruning is manual under #627.
- **Retired witnesses, L97.** Six `scripts/smoke-tests/witnesses/` scripts failed at HEAD and are retired. Successors: #615 → `control-state-distribution.integration.test.ts`; #543 → `resolve-engine.test.ts`; #572/#576 → `legacy-removal-701.test.ts`. L97 says no retained replay is ungated.
- **Controls, L99.** Clean `none` exits 0. Forcing a wrong expected exit makes `pnpm regression:replay` exit 1. The unmodified script exits 0.

These notes cover the whole file and were written for this task. You do not need to read the file again to check them.
Read exact lines of /Users/gianlucacarucci5/projects/pair-worktrees/pair/756/docs/testing/regression-inventory.md (offset and limit, for example offset 120, limit 40) only when you must quote exact text, or right before you Edit or Write this file. A range under 100 lines and under about 2,000 tokens; if the lines are long, use a smaller limit, for example 10, passes through as exact text.
Reading this file again, or a range of 100 lines or more or over about 2,000 tokens, returns these same notes. For the exact text of all of it, ask the person to type /input-router full, then read it againMeasured, not derived. Before = `46082716c` (merge base, no #756 change); after = `af7f72710` (HEAD of the measured code). Separate temporary worktrees (`pnpm install --frozen-lockfile`, `pnpm exec turbo build`), Node 24.15.0, pnpm 10.15.0, 10 cores, runs sequential. Cold = `.turbo`, `.vite`, `.vitest` and `node_modules/.cache` deleted first; warm = run straight after. Each stage of `quality-gate` (the first turbo command split into `ts:check`, `test`, `lint`) ran as its own timed command; test = `turbo test`, `test:integration`, `test:e2e`, `workflows:test`, `dev-scripts:test`, `regression:replay`; build/lint = every other stage (the build runs inside the first turbo stage that needs it).

The host was shared with other agent sessions (load average 10 to 40 on 10 cores). Stage times vary up to 2x between identical runs, and `turbo test` and `test:integration` hit timeouts in several runs (marked FAIL, wall time still counted). Full-gate runs took 20 to 40 minutes each, so n=1 per cell, not 3: medians are the single value. Only the replay was run 3 times.

| Full gate, sum of stages (s) |                               Before |                                 After | Test / build-lint split (before; after) |
| ---------------------------- | -----------------------------------: | ------------------------------------: | --------------------------------------- |
| Cold, 1 run                  |             1300.6 (turbo test FAIL) |                        1562.0 (green) | 1199.0 / 101.6; 1409.8 / 152.2          |
| Warm, 1 run                  | 729.8 (turbo test, integration FAIL) | 1272.8 (turbo test, integration FAIL) | 656.3 / 73.5; 1150.7 / 122.1            |

A first cold before run at load 35 summed 2305.0 s (test 1993.3, build/lint 311.6; 2 FAIL). Its `dev-scripts:test` stage alone took 1472 s, so it is not comparable.

The gate delta is exactly one stage: `regression:replay` is the only change to the `quality-gate` command between the SHAs (`package.json`, `ci.yml`). The replay itself, after tree, 3 runs each, all exit 0:

| `pnpm regression:replay`      | Runs (s)            |   Median |
| ----------------------------- | ------------------- | -------: |
| Warm (build present)          | 117.0, 141.9, 176.1 |  141.9 s |
| Cold, replay only             | 112.5, 131.2, 113.2 |  113.2 s |
| Cold, preceding `turbo build` | 25.8, 18.0, 18.5    |   18.5 s |
| Inside the gate (cold, warm)  | 313.1, 321.7        | n=1 each |

The replay's own median (113 to 142 s under load; 55 s on an idle host in an earlier run) is the reliable delta. The gate totals above are inside the run-to-run noise: the after cold run was slower than before cold, and the after warm run was slower than before warm, mainly in `dev-scripts:test` (505 to 762 s, unchanged code). Commands: `pnpm quality-gate` stages as listed, `pnpm regression:replay`, `pnpm exec turbo build`.

Case counts per lane at HEAD (ledger rows not retired, by trigger): vitest 989, integration 56, dev-scripts 16, incident-replay 5 (4 modes plus the #615 build-tree replay), smoke-ci 376. The replay adds 5 cases to the final gate and none to the increment, pre-commit, push or review gates. Those four stages run zero replays by construction (see above), so their delta is zero.

.
