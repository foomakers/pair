# Decision: The factory timer is one cron entry per repository

## Date

2026-12-30

## Status

Active

## Category

Tooling Preference

## Context

Story #929, epic #666. `factory tick` needs something to call it on macOS and on headless Linux. The maintainer chose cron and a 5-minute default on 2026-12-24.

## Decision

- `pair-cli factory install` writes one marked entry in the user's crontab for the main checkout. Schedules stay in the factory file.
- The marker is a hash of the main checkout path. Install and uninstall change only the entry that carries it.
- The entry stores `PATH` as captured at install and no other shell variable except `USER`, taken from cron's `LOGNAME`. Claude Code on macOS needs `USER` to find its login.
- The entry stays within 998 characters, which the cron of macOS and Debian accepts. Directories that do not contain a required tool are left out when `PATH` is too long.
- Install checks tools and logins with that environment and refuses on a missing one.

## Alternatives Considered

- **launchd and systemd timers**: two mechanisms to maintain.
- **One entry per line**: duplicates the schedules of the factory file.
- **A protected credential file**: not needed while the tools keep their own logins.

## Consequences

Trackers that authenticate only through a variable cannot run from the timer. Logins inside a real cron session are verified live in #908.

## Adoption Impact

None. No dependency is added.
