# Skill evals gate ceiling raised to 40 USD

## Status

Accepted (user decision), 2026-12-16.

## Context

The local `gate-skill-evals` PR gate ran `pnpm evals --changed --max-cost-usd 10`. The 10 USD cap could stop a run on changes touching several skills.

## Decision

Raise the ceiling to 40 USD: `pnpm evals --changed --max-cost-usd 40`. Indicative spend stays about 10 USD. 40 USD is a hard ceiling, not a spending recommendation.

## Consequences

Runs on wider changes complete instead of aborting on cost. Worst-case spend per gate run is 4x higher.
