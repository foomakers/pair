# Test pattern ledger (#770, AC-1)

Counts from `git ls-files '*.test.ts' '*.test.tsx'` (423 files) on the branch head. Adoption precedence: `.pair/adoption/` over `.pair/knowledge/`, project `CLAUDE.md` testing rules as the shared summary.

| Pattern | Rule (source) | Example | Result |
|---|---|---|---|
| Skip / focus | no skip or only (`CLAUDE.md` Testing; `behavior-first-tests.md`) | `dev-tools/src/quality-gates/sync-version-in-docs.test.ts:100` `it.skip` (U6 quarantine, tracked in `docs/testing/test-policy.config.json`) | Deviation, documented quarantine; retained. `skipIf(!hasGit)` in 2 `pair-cli` integration files = environment guard, accepted. Other hits (`test-audit/gates.test.ts`, `test-audit/inventory.test.ts`) are fixture strings of the audit tool |
| Sleeps | no sleep (`CLAUDE.md`; `fast-tests.md`) | 16 files match `setTimeout or sleep(` (`pair-cli` 9, `dev-tools` 4, `content-ops` 2, `workflows` 1) | Mostly fake timers, timeouts under test or fixture strings; no real-time wait added. Lint cannot tell them apart reliably: review-enforced |
| Snapshots | no whole-object snapshot | 1 file, `test-audit/gates.test.ts:64`, fixture string for the detector | Compliant |
| Mocks | mock only external boundaries; prefer in-memory doubles (`CLAUDE.md`; TDD discipline rule 5) | `vi.mock(` 23 files (`pair-cli` 14, `content-ops` 3, `knowledge-hub` 2); `vi.spyOn` 50 files (`pair-cli` 38); `InMemory*` doubles in 98 files | Gap: no ADL fixes which modules count as external boundary; judged per case in review, not lint-detectable |
| Parameterized classes | one equivalence class = one case (`CLAUDE.md`) | `it.each`/`test.each` in 137 files (`pair-cli` 46, `workflows` 44, `knowledge-hub` 27) | Compliant; linkStyle update tests parameterized in this PR |
| File naming / placement | `<file>.test.ts` unit of `<file>.ts`; classes `.integration`, `.e2e`, `.ct`; `contracts/` for external artifacts (ADL `2026-12-02-test-file-naming-convention`) | `tools/oxlint-config/test-naming-plugin.mjs` | Conflict with ADL 2026-07-18 naming part: superseded by the new ADL. Enforced: `pair-test/file-name`, `pnpm test-names:check`, baseline empty |
| Direct-fs pinned lists | pinned paths must exist | `direct-fs-guard-no-deferral` contract | Updated to merged paths in this PR |
| Runner setup | one runner per file: vitest vs Playwright (`.ct`) | `website` component tests | Compliant after split |
| Redundant checks | distinct failure, named witness (`behavior-first-tests.md`, #762 AC-4) | `handler.integration`, `session-command`, `workflow-host`, install/update `handler.test` | 6 removed with witnesses (see commits); pair-cli unit -9, integration -1, dev-tools -1 |

## Assumptions (open ambiguities)

- "External boundary" for mocks is not enumerated in adoption: assumed fs, network, process, clock. Confirm in review.
- Sleep/skip detection by lint is limited to the syntactic forms; existing config already covers what the Oxlint stock rules cover; no new rule beyond `pair-test/file-name` was found with a reliable signature and zero false positives on the repo. Verification for the rest: review checklist in `behavior-first-tests.md`.
- Mutation score: not measured.
