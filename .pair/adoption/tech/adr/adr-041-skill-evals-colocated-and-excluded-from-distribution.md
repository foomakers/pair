# ADR-041: Skill evals are colocated in the skill folder and excluded from distribution

## Status

Accepted. Supersedes the per-artifact layout of [2026-07-18-conformance-test-per-file-not-per-story](../../decision-log/2026-07-18-conformance-test-per-file-not-per-story.md).

## Date

2026-12-02

## Context

`packages/knowledge-hub/src/conformance/` held tests that read skill and guideline markdown and asserted phrases. They failed on rewording and passed on a skill that behaved wrongly (story #792). Behavior is verified by running the skill with a model, so those checks are replaced by evals. Evals and the tests that remain need a home, and users must not receive them.

## Options Considered

### Option 1: Colocate `*.eval.*` in the skill folder; packaging excludes the glob

- **Pros**: the eval moves with the skill; one registry key (`exclude`) already exists; no second tree.
- **Cons**: the dataset skill folder holds non-shipped files.

### Option 2: A separate `evals/` tree at the package root

- **Pros**: dataset stays clean.
- **Cons**: skill and eval drift apart; a rename needs two edits.

### Option 3: Keep the conformance directory, one file per artifact

- **Pros**: no change.
- **Cons**: it is the problem this story removes.

## Decision

Choose option 1.

- **Placement.** Evals (`<skill>.eval.yaml`) and tests that stay live in the skill's own folder (`.skills/next/` or `.skills/<group>/<name>/`). The oxlint rule `pair-placement/eval-test-in-skill-folder` fails a JS/TS eval or a test under `.skills/` outside a skill folder. YAML evals (`*.eval.yaml`, all shipped ones) are checked by the runner, which refuses misplaced or invalid suites; `pnpm evals --validate-only` (no model, seconds) runs in `quality-gate`.
- **Exclusion.** The `skills` registry in `apps/pair-cli/config.json` declares `"exclude": ["*.eval.*"]`. `isExcluded` accepts a glob segment; `collectLayoutFiles` applies the registry `exclude`, so `pair package`, `kb-validate`, installs and the installed mirrors never carry evals. Mirrors, checksums and `llms-index` are computed from what is copied, so they follow.
- **Configurable.** The pattern is the `exclude` array of the registry: change it in the config, no code.
- **Runner.** `claude plugin eval` over a plugin directory the harness lays out (`pnpm evals`). Run real-model evals on demand or through the local PR gate for changed canonical skill folders (`pnpm evals --changed`). The gate uses the existing local Claude login and a hard `--max-cost-usd`. Nightly, release and manual GitHub Actions runs validate suite definitions without a model credential. `quality-gate` continues to run validation only.

## Consequences

### Benefits

- Skill changes are verified by behavior; evals travel with the skill and never reach users.

### Trade-offs and Limitations

- Real-model evals need an authenticated local Claude session and have a capped cost; results are statistical (3 runs per case, threshold below 1.0).
- The lint rule only sees JS/TS files; YAML evals are guarded by the runner in `quality-gate` via `--validate-only`.
