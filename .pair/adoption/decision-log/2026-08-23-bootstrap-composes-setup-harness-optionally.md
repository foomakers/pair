# Decision: bootstrap composes setup-harness, optionally

## Date

2026-08-23

## Status

Active

## Category

Process Decision

## Context

Story #450 (agent-harness setup) ships `/pair-capability-setup-harness` as a distributed **product capability** — authored in the dataset (`packages/knowledge-hub/dataset/.skills/capability/setup-harness/`) and mirrored to all 6 skill targets, same shape as `/pair-capability-setup-pm` and `/pair-capability-setup-gates`: any project that installs pair gets it, it is not a config specific to this repo.

Open point: whether `/pair-process-bootstrap` (the end-to-end new-project setup orchestrator) also composes it. Bootstrap composes `/pair-capability-setup-pm` as **Required** in its finalization phase, but not `/pair-capability-setup-gates` or any assess-* skill unconditionally (optional, invoked only when installed, per its Composed Skills table).

## Decision

`/pair-process-bootstrap` composes `/pair-capability-setup-harness` in its finalization phase, as an **optional** step — treated like `assess-*` skills (proposed, skippable, graceful-degradation if not installed), not as a `/pair-capability-setup-pm`-style required step.

Rationale: most projects stay on the harness already in use by their developer (frequently Claude Code) and never need to declare anything in `tech/automation.md` — the zero-configuration path is a first-class outcome (AC6 of #450), not a fallback.

Neither `pair-cli` nor `pair-assistant` is extended to install/configure a harness:

- **`pair-cli`: no.** The story's strategy is "KB content plus one skill; zero application code" (Business Rule 4: "if it requires code, the framework is wrong"). Provisioning is the skill's job, as for `setup-pm`/`setup-gates`, neither of which has a CLI subcommand.
- **`pair-assistant`: no mechanism change, one discoverability row.** The Claude Code marketplace plugin's entry-point skill (`packages/knowledge-hub/dataset/plugin/skills/pair-assistant/SKILL.md`) exists only in the plugin channel ("This assistant exists only in the plugin") — pi and opencode read `.claude/skills/` and `.agents/skills/` directly per ADR-005. Its Step 6 already dispatches to any installed skill "by bare name". One row is added to its "Intent → where the answer lives" table ("configure this project for pi/opencode" → `/pair-capability-setup-harness`).

This is a scope extension of story #450 (way-of-working: "implementation never files a card, it extends the story" — [2026-08-12-implementation-never-files-a-card-it-extends-the-story.md](2026-08-12-implementation-never-files-a-card-it-extends-the-story.md)), not a new card.

## Alternatives Considered

- **Required composition, same as `/pair-capability-setup-pm`**: rejected — forces every new project through an explicit harness decision even when the implicit default (stay on the current harness) is correct, contradicting AC6's zero-configuration guarantee.
- **No bootstrap composition at all (standalone-only, like `/pair-capability-setup-gates` today)**: acceptable but rejected — a developer who does not already know `/pair-capability-setup-harness` exists would never discover it during onboarding.

## Consequences

- `/pair-process-bootstrap`'s `SKILL.md` gains `/pair-capability-setup-harness` in its Composed Skills table (Optional), and a finalization-phase step that offers it, mirroring the optional-composition pattern used for assess-* skills.
- `/pair-capability-setup-harness` itself is unchanged and remains fully invocable standalone.
- `tech/automation.md`'s zero-configuration path (AC6) stays the default outcome of a bootstrap run that declines the harness step.

## Adoption Impact

None to this repo's own adoption files — `bootstrap` already ran for `pair` itself; this changes the **dataset skill's** composition behavior for future/other projects' bootstrap runs (dataset `SKILL.md` files, story #450), not `.pair/adoption/**`.
