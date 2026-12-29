# ADR-048: Fleet runner as one foreground process per machine

## Status

Accepted

## Date

2026-12-24

## Context

A machine enrolled through [ADR-047](adr-047-fleet-enrollment-one-time-code.md) has to stay visible on the [Fleet hub](adr-046-fleet-hub-node-http-postgres.md) and tell it which repositories it follows. Runs on the machine must keep working when the hub is down. [Story #884](https://github.com/foomakers/pair/issues/884)

## Options Considered

- **System service (launchd, systemd)**: restarts by itself, but needs an installer per platform. Out of scope for the first increment.
- **Self-detaching daemon**: no terminal to keep open, but the CLI would own log files and restarts.
- **Foreground process**: the user chooses `tmux`, `nohup` or a service of their own.

## Decision

`pair-cli fleet start` runs one foreground process per machine user.

- **One process.** `~/.pair/fleet/fleet.pid` is the local lock. A PID that is dead, belongs to another command or equals the new process's own is stale. The hub refuses a second active `bootId` of the same runner.
- **Sequence.** The process reads the hub cursor with an empty batch at startup and continues from the higher of it and the last acknowledgement in `state.json`: a hub restored from a backup is behind, and ignores a hello with an old sequence. When the cursor moves back while the process runs, it sends hello again.
- **Failures.** An unreachable hub never ends the process: it resends the same event after 1 second, doubling up to 60. A revoked credential, another active process or no common protocol version ends it with exit code 1.
- **Local state.** The process writes `state.json`. `fleet status` reads local files only, so it also works offline.
- **Repositories.** `repos.json` lists what `--repo` added, as path and `owner/name` of the `origin` remote. The remote URL is never stored or printed, because it can hold a password.

## Consequences

- Nothing restarts the process after a crash or a reboot.
- After a crash the hub accepts a new process once the old one is offline, up to 3 minutes later.
- Repositories without an `origin` of the form `owner/name`, such as nested GitLab groups, cannot be followed: the [protocol](adr-045-fleet-protocol-v1.md) has no name for them.

## Adoption Impact

- [Architecture](../architecture.md#workflow-execution): the runner process.
