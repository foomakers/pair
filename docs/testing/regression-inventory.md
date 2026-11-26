# Regression test inventory

Baseline `e2dac9e3` · [#756](https://github.com/foomakers/pair/issues/756) · [case ledger](regression-cases.csv)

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
| Node · dev scripts | 7 | See the dev-scripts runner |
| Bash · packaged CLI smoke | 35 scenarios | 30 CI-safe and 5 local-only |

Run `pnpm -C <package-path> exec vitest list --json=<file>` for case names or add `--filesOnly` for file reconciliation. Run Playwright with the package script's config and grep options plus `--list`. The workflow runner selects the installed `.claude/workflows/` tree and runs the board suite in disjoint name shards when its checked hash matches. Its dataset sources are mirrors of the same obligations. The Knowledge Hub Vitest configuration excludes that dataset workflow tree. Its two red snapshot wrapper tests explicitly invoke nested Node fixtures, which are listed separately as witnesses.

The smoke runner enumerates `scripts/smoke-tests/scenarios/*.sh` locally and takes the CI names from [the smoke manifest](../../scripts/smoke-tests/lib/ci-tests.sh). All 35 files are executable and present, with one manifest disposition each. Packaging is a preflight for the ordinary scenarios. Review assertions within a scenario individually when several faults share a fixture.

## Exceptions and open obligations

- [#742](https://github.com/foomakers/pair/issues/742) owns the CLI suite split, isolation, and historical exclusion dispositions. The baseline Vitest list collected zero files from the 64-entry [exclusion manifest](../../apps/pair-cli/temporarily-excluded-integration-tests.json). Every excluded path has a ledger record. Match the baseline path and test name to #742's final witness, lane, or deletion evidence after #701 and #710 land. Fourteen excluded paths still require case-level review in that ledger.
- [#613's three U6 quarantine entries](test-policy.config.json) still match test declarations. Their shared fixture order failures remain open coverage obligations. The three cases stay visible in the ledger with their skip status.
- Playwright's ordinary component scripts filter `@a11y-report`. The same configs with `--list --grep @a11y-report` collected 16 brand cases and two website cases. Their separate `a11y:report` package scripts produce report artifacts.
- The CLI smoke suite has five local-only scenarios. The manifest records their network, credentials, and published-artifact prerequisites. The release workflow's default-source attempt in the npm smoke script is a warning-only observation.
- The explicit Node commands `node --test qa/control-state-615.test.mjs` and `node --test scripts/smoke-tests/lib/run-card-omission.test.js` sit outside the configured workflow and dev-script paths. Review their placement with the #615 and #572 owners when reconciling cycle retirement.

When fixing a defect, update the row that identifies its owner and witness. When moving or retiring a witness, record the successor assertion or deletion change, and keep a controlled failure and passing control in the change evidence.

## Witness ownership

| Fault | Owner and retained witness | Boundary |
| --- | --- | --- |
| #407 bounded flattening misplaces a nested entry | [Naming transforms](../../packages/content-ops/src/ops/naming-transforms.test.ts) checks bounded path construction through the exported transform. [Copy transforms](../../packages/content-ops/src/ops/copy/copy-directory-transforms.test.ts) checks rejection of an over-depth entry and the nested backlink in the copy operation. | Ordinary content-ops Vitest. The path, copy rejection and rewritten link are separate outcomes. |
| #687 seal retry loses prior state or touches unrelated data | [Seal conformance](../../packages/knowledge-hub/src/conformance/red-snapshot-r5.test.ts) invokes the installed and dataset fixtures for retry, clean seal and dirty-directory refusal. | Knowledge Hub Vitest and the existing Git integration fixture. |
| #687 cleanup commits production edits staged by the user | [Publication conformance](../../packages/knowledge-hub/src/conformance/red-snapshot-push-regression.test.ts) invokes the function and CLI witnesses for both representations. The [whole-index probe](../../packages/knowledge-hub/src/conformance/fixtures/red-snapshot-whole-index-probe.mjs) exercises four clean and four faulted staged-index cases in copies. | Existing Git boundary. The whole-index change made all four targeted cases fail. The fixed script passed all four. |
| #550 packaged round-trip changes a link or a file | [Package round-trip scenario](../../scripts/smoke-tests/scenarios/package-roundtrip.sh) compares resolved link targets and installed files. The controlled package variants reach this same check through the existing replay. | Ordinary packaged CLI smoke and a standalone replay with a delegating CLI wrapper. |
| #550 reinstalled CLAUDE.md differs from AGENTS.md | The same smoke scenario checks the reinstalled file pair before the tree comparison. | Packaged CLI smoke. This has a different assertion from the link and extra-file cases. |

In the #550 replay, the clean case returned zero. A retargeted link to a different existing file, a changed line in the reinstalled CLAUDE.md, and a ZIP with an extra file each produced a nonzero scenario exit. The first and third variants regenerate the checksum so archive validation can reach the tree comparison. All three variants still have independent ledger entries.
