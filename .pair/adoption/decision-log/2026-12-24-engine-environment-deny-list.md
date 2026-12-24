# Decision: Engine processes receive a deny-listed environment, opt-in

## Date

2026-12-24

## Status

Active

## Category

Convention Adoption

## Context

Story #919, epic #716. `pair run` gives an engine process the driver's whole environment, so an agent can read credentials it does not need. The maintainer decided the rule, the opt-in and its location on 2026-12-24.

## Decision

- The project opts in with `.pair/adoption/tech/engine-environment.json`: `enabled` (required), `allow`, `deny`. Entries are names or `*` patterns, case-insensitive, never values. An invalid file refuses the run before any launch.
- Denied by default: `*_TOKEN`, `*_SECRET`, `*_KEY`, `*_PASSWORD` and the cloud credential names those patterns miss.
- First match wins: variable the engine requires, exact `allow`, exact `deny`, `allow` pattern, `deny` pattern, default exception, default deny. Anything else passes.
- `GH_TOKEN` and `GITHUB_TOKEN` are the default exception, until the driver mediates code host writes. A `deny` entry removes it.
- The engine map declares what each engine requires: its own documented authentication variables. Cloud account credentials (AWS, Google Cloud, Azure, Cloudflare) are never required, even for an engine that reaches its model through them: the project allows them by name.
- The file is read from the main checkout, so a card's worktree cannot change it. Only engine processes are filtered; gates, git and code host commands keep the full environment.
- The protection becomes the default for everyone in a later release.

## Alternatives Considered

- **Allow list**: safer against unknown names, but breaks engines and tools silently on first use. Possible later.
- **Declaration in the workflow**: a workflow file could weaken the protection of the machine running it.
- **Passing cloud credentials to cloud-backed engines automatically**: gives every agent the account's credentials without a project decision.

## Consequences

A secret whose name matches no pattern still passes until the project denies it. Secrets in files on disk are not covered. Rollback: set `enabled` to `false`.

## Adoption Impact

`adoption/tech/architecture.md` records the convention.
