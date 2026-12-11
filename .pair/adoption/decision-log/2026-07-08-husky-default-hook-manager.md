# Decision: Husky as Default Git Hook Manager

## Date

2026-07-08

## Status

Active

## Category

Tooling Preference

## Context

Story #232: `pair-capability-setup-gates` provisions Git hooks (pre-commit lint/type-check, pre-push lint) and needs a KB-wide default hook manager when none is on disk. Open question **Q11**, cited as "decision Q11" / "D21"; this record is its durable home.

## Decision

**Husky is the KB default Git hook manager.** `pair-capability-setup-gates` installs husky (`.husky/pre-commit`, `.husky/pre-push`, `"prepare": "husky install"`) when provisioning hooks on a project with no hook manager already detected on disk.

Follows **D21** ("Adoption = solo delta", convention over configuration): a project accepting husky writes nothing to its adoption files. A project may override the hook manager by recording the override in [way-of-working.md](../../../.pair/adoption/tech/way-of-working.md); `setup-gates` reads that override before defaulting to husky, and an already-detected on-disk hook manager (Step 1.3 of `SKILL.md`) takes precedence over both.

## Alternatives Considered

- **lefthook**: faster, but adds a non-JS toolchain to every bootstrapped project; inconsistent with the JS/TS-first KB (`tools/*` assume Node).
- **simple-git-hooks**: lacks husky's `prepare` lifecycle integration, less known; onboarding friction.
- **No default (always ask)**: rejected — contradicts D21; forces every bootstrap to answer a low-stakes question.

## Consequences

- `pair-capability-setup-gates` (dataset + installed mirror) provisions husky by default; no adoption change for projects accepting it.
- Projects that already use a different hook manager, or that explicitly record an override in `way-of-working.md`, are unaffected; `setup-gates` defers.
- Non-JS projects degrade to a documentation pointer (see [shared-config-packages.md](../../../.pair/knowledge/guidelines/code-design/quality-standards/shared-config-packages.md) § Non-JS / Polyglot Projects) — husky skipped, not forced.

## Adoption Impact

- No mandatory adoption change (D21).
- [way-of-working.md](../../../.pair/adoption/tech/way-of-working.md) gains an optional "Hook manager" override field, used only when a project deviates from husky.
- `pair-capability-setup-gates` `SKILL.md` (dataset + installed mirror) documents this decision inline (Notes section: "Hook manager default: husky (decision D21/Q11)").
