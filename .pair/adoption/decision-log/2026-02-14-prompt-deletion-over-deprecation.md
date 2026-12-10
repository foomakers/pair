# Decision: Delete prompts instead of deprecation notices

## Date

2026-02-14

## Status

Active

## Category

Process Decision

## Context

Story #105 planned a transition period for `.github/prompts/` (deprecation notices pointing to the equivalent skill). All 30 skills are implemented and installed; prompts are superseded, no external consumers, all agent files reference skills. Dead files cost maintenance (syncing, linting, config includes).

## Decision

Delete `.github/prompts/` entirely (32 files), no deprecation notices. Product owner decision; all entry points (AGENTS.md, `.github/agents/`, CLAUDE.md) already reference skills.

## Alternatives Considered

- **Deprecation notices (original AC-16 plan)**: Keep prompts with a header pointing to the skill. Rejected: maintenance for zero benefit.
- **Partial deletion**: Delete only prompts with exact skill equivalents. Rejected: all have one.

## Consequences

- `.github/prompts/` no longer exists in the repository or installed copies.
- `config.json` updated to remove `/prompts` from the `github` registry `include` array.
- `.prettierignore` updated to remove the prompts pattern.
- `backup-service.test.ts` fixtures updated to remove prompts references.
- No transition period: old prompt names give "not found".

## Adoption Impact

- `config.json`: `/prompts` removed from `github.include` array
- No adoption file update needed — prompts were not tracked in adoption files.
