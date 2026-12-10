# Decision: install reports three outcomes — absent is not failed — and the exit code follows the failures

## Date

2026-08-19

## Status

Active

## Category

Convention Adoption

## Context

`pair install` classified every registry as ok or not-ok. A source that legitimately does
not ship a registry — every external KB ships `knowledge` + `skills` and never `adoption`
— therefore ended on:

```text
! Installation finished with errors (2 ok, 3 failed, 79ms)
```

with **exit code 0**: absent reported as failed, and the text disagreeing with the status
code. Both were documented as known limitations in three documents (`external-kb.mdx`, the
scaffolded KB README, the seed skill) rather than fixed.

The same story (#396, consolidating #397) made `install --source` honour the source KB's
own `pair.config.json`, a second reason a registry may not be installed: the source
declares one this CLI has no definition for.

## Decision

**Install classifies every registry as `ok`, `skipped` or `failed`, and derives the exit
code from that same tally.**

- **Absent is not failed.** A registry the source does not contain is `skipped` with the
  reason `not shipped by this source`: named in the summary, never counted as a failure,
  never affects the exit code.
- **`skipped` never masks a real failure.** A registry that IS shipped and breaks stays
  `failed`, is reported with its error, and makes the command exit non-zero.
- **One broken registry does not abort the ones after it.** A per-registry error is caught,
  reported, and carried out through the exit code, instead of throwing past the summary.
- **Exit code = f(tally), computed once**, and published as such in the CLI's Exit Code
  Contract (`reference/specs/cli-contracts.mdx`) — `1` is no longer "validation error"
  alone for these two commands. Non-zero when anything failed, **or** when the run
  installed nothing at all (a no-op is not a success). Zero otherwise, including with any
  number of skips.
- **The summary text and the log line are built from the same tally AND the same verdict**
  (`ui/summary.ts`), so console headline, detail lines and diagnostics log cannot drift
  apart or from the status code. The log line says `finished with errors` / `did nothing` /
  `complete` exactly as the headline does.
- **A no-op is REPORTED, not thrown.** A source that ships nothing installable produces a
  summary — every registry named with its resolved source → target and its skip reason,
  `Nothing to install (0 ok, N skipped — not shipped by this source)`, exit 1 — instead of
  the pre-flight error `Dataset root has no content for configured registries`. That
  pre-flight (`validateDatasetContent`) is removed. The no-op does not touch the project: a
  registry whose source is absent is decided BEFORE `ensureDir`, so no empty parent
  directories are created, and the project index (`.pair/llms.txt`) is written only when
  something was installed.
- **A partial run — and an empty one — records no version marker.**
  `recordInstalledVersion` is skipped when anything failed OR when nothing was installed
  (gated on `ok > 0` in BOTH commands, not only on `failed === 0`): a
  `.pair/.kb-version.json` written in either case says the KB is fully installed, silencing
  the drift hint while content is missing and leaving the re-run to abort on "target
  already exists".
- **The summary is the LAST thing both commands print**, after everything that can still
  fail and roll the run back: the link transformation, the project index, the marker and
  the backup commit (`applyLinkTransformation`, `writeProjectLlmsTxt` and
  `recordInstalledVersion` swallow their own errors; `BackupService.commit` does not). No
  `✓ Update complete` above `Rolling back...` and a non-zero exit.
- **The exit code has to survive the process, not just the handler.** The CLI entry point
  force-exits (open HTTP handles from a KB download otherwise hang it), and Node's
  `process.exit(0)` with an EXPLICIT code overrides a previously assigned
  `process.exitCode`. `main()` therefore forwards `finalExitCode(process.exitCode)` — without
  it every command routed through `dispatchWithExitCode` (`install`, `update`, `kb-verify`,
  `kb-info`, `kb-cache`) prints its failure and exits 0. Only a test that observes the REAL
  process can see this, so the smoke suite asserts a non-zero status on a failing install.

## Alternatives Considered

- **Keep absent registries as failures and only fix the wording.** Rejected: the count
  itself is the lie — "3 failed" in a green-path install trains the reader to ignore the
  summary.
- **Treat a registry-level failure as fatal (the previous behaviour).** Rejected: one
  failure per run on a batch of independent copies, and it hid the summary entirely. The
  partial-write blast radius is unchanged either way: the throw already happened after some
  files were written.
- **Exit 0 when everything is skipped.** Rejected: a run that installed nothing looks
  identical to a successful one to any script reading only the status code.
- **Make the skip reason free text at each call site.** Rejected: reasons are the grouping
  key of the summary's detail lines, so they are exported constants
  (`SKIP_NOT_SHIPPED`, `SKIP_UNKNOWN_REGISTRY`); a typo would split one group into two.

## Consequences

- **`RegistryResult.ok: boolean` is replaced by `status: 'ok' | 'skipped' | 'failed'`**, with
  `reason` for skips. `ok` is not kept alongside `status`: two fields that can disagree.
- **The contract is the same for `install` and `update`** — the outcome model, the exit
  code, and the source-KB declaration (see the sibling ADL). Both skip a registry the source
  does not ship, both return an exit code, and both are dispatched through
  `dispatchWithExitCode`, like the `kb-*` commands. `pair update --source <external KB>` no
  longer reports registries the source does not ship as updated.
- **The FAILURE PATH is deliberately not shared.** `install` continues past a broken
  registry and carries the failure out in the tally; `update` keeps its
  rollback-then-rethrow semantics: a per-registry error propagates out of
  `updateRegistries`, restores the backup and rethrows. A partial update never reaches the
  version marker, and update's exit code can only be 1 through the no-op branch
  (`total > 0 && ok === 0`), never through `failed > 0`. Update therefore guards the marker
  on `ok > 0` only — a `failed === 0` guard there would read as continue-on-failure parity
  the command does not have.
- **`update`'s user-visible exit code changed** and is documented as such in
  `external-kb.mdx`: a source shipping none of the installed registries now exits non-zero
  where it used to exit 0.
- **Behaviour change**: a flatten name collision no longer rejects out of the handler — it
  is reported as a failed registry with the collision message and exit 1. Install still
  does not silently succeed and the collision is named; the channel changed.
- **The three documents that described the workaround are part of this change.**
- **The per-registry steps the two commands share are one module** (`commands/registry-run.ts`:
  `finalizeRegistryCopy`, `reportNotShipped`, `declaredButUnknownResults`). The loops stay
  separate because the failure paths differ; only what must not drift is shared.
- The scaffold-kb smoke scenario asserts the green summary, a non-zero PROCESS exit on a
  failing install, and fails if absent registries are reported as errors again.

## Adoption Impact

- No `tech/` adoption file changes: this decides how our own CLI behaves, not what the
  project adopts.
- `apps/website/content/docs/customization/external-kb.mdx` — the "counted as failed"
  caveat is replaced by the real output.
- Sibling record: the source-declaration precedence this story also introduces — and the
  trust boundary it opens — is decided in
  [2026-08-20-source-kb-declaration-is-validated-not-trusted.md](2026-08-20-source-kb-declaration-is-validated-not-trusted.md)
  and documented for users in `apps/website/content/docs/reference/configuration.mdx`
  (Resolution Order), where the config schema lives.
