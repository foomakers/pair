# Decision: Run board sync on pull_request

## Date

2027-01-01

## Status

Active

## Category

Process Decision

## Context

[GitHub blocks pull_request_target by default](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/) on public repositories. [#982](https://github.com/foomakers/pair/issues/982) also found that the default token could not access Projects.

## Decision

Use `pull_request` for board sync. Only same-repository PRs from authorized senders can move a card. Check out the default branch so the scripts receiving `PAIR_PROJECT_TOKEN` come from there. Name the secret when a transition fails without it.

## Alternatives Considered

- Allow `pull_request_target` by policy. Board sync needs no fork privileges. Keep the trusted trigger for explicit approval because a PR must never control its own authorization.
- Rely solely on Pair skills. This misses PRs opened and closed by hand.

## Consequences

Maintainers must supply and renew the project token. [Merge conflicts prevent a PR run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request). Inspect drift with `node .claude/skills/pair-capability-workflow/scripts/board-audit.mjs` and repeat with `--apply` to repair it.

## Adoption Impact

[Way of working](../tech/way-of-working.md#state-mapping) records the trigger, checkout and repair requirement.
