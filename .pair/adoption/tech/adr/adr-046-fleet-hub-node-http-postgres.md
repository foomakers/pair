# ADR-046: Fleet hub on node:http and Postgres

## Status

Accepted (amended 2026-12-24 — [ADR-047](adr-047-fleet-enrollment-one-time-code.md) adds enrollment routes to the proxy)

## Date

2026-12-23 (amended 2026-12-24)

## Context

Fleet needs one place that collects runs from every machine through the [Fleet v1 protocol](adr-045-fleet-protocol-v1.md). The first increment is read-only and self-hosted, with one hub and no login. The CLI had neither an HTTP server nor a database client. [Story #882](https://github.com/foomakers/pair/issues/882)

## Options Considered

- **HTTP**: a framework adds routing and middleware for a handful of routes. `node:http` covers them with no dependency.
- **Storage**: SQLite needs no service but does not fit a hosted hub. DynamoDB ties the first increment to a cloud provider. Postgres runs locally and on a VPS.
- **Data model**: relational columns for every payload field would need a migration at each protocol change. JSONB documents with explicit key columns can move to a key-value store later.

## Decision

`pair-cli fleet server --db <url>` runs the hub with `node:http` and the pinned `pg` client on Postgres 16. Docker Compose supplies the database.

- **Storage.** Numbered SQL migrations run at startup under an advisory lock. Tables hold a JSONB `doc` beside explicit keys: `runners`, `events`, `runs`, `steps`, `presence` and `rejected_types`. PostgreSQL JSONB rejects NUL and lone surrogates, so both are stored as U+FFFD.
- **Network.** The hub listens on `127.0.0.1`. Reads require a loopback peer, a loopback `Host` and no forwarding header. A TLS proxy on the same host exposes `POST /v1/events` and the enrollment routes of [ADR-047](adr-047-fleet-enrollment-one-time-code.md). Remote readers use an SSH tunnel until login exists.
- **Credentials.** A runner sends `Authorization: Bearer <credential>`. The hub stores its SHA-256 hash. Credentials are random and high-entropy, so a slow password hash adds nothing. A credential can send events only for its own runner.
- **Cursor.** `ackedSeq` starts at 0 and advances over contiguous sequences. It stops at a gap. A later `run.snapshot` closes the gap, because an ordered outbox sends one only after dropping events it can no longer replay.
- **Projection.** Each run and each step keeps the sequence it was last updated from and ignores older events. A snapshot replaces all steps except those updated from a newer event. A newer `pairinstance` starts the projection again. Every projected record carries `observedAt` and `source`.
- **Presence.** A runner is `stale` after 60 s without a heartbeat and `offline` after 180 s or a `bye`. The hub measures this with its own clock. A `hello` from another `pairboot` gets 409 until the previous process is offline. While the hub still sees the previous process, that check also compares the event times of both processes, so replaying an old outbox does not look like a second process.
- **Retention.** Events older than 30 days by receipt time are deleted. The period is configurable. Projections stay.

## Consequences

- Operators run Postgres and back it up. The hub needs no other service.
- After a crash, a new process can wait up to 180 s for its `hello` to be accepted.
- Projections have no retention, so `runs` and `steps` grow with the number of runs.
- Enrollment ([#883](https://github.com/foomakers/pair/issues/883)) writes `runners`. The runner process ([#884](https://github.com/foomakers/pair/issues/884)) and run projection ([#885](https://github.com/foomakers/pair/issues/885)) are clients of this API.

## Adoption Impact

- [Tech stack](../tech-stack.md): Postgres 16, `pg` and `@types/pg`.
- [Architecture](../architecture.md#workflow-execution): hub boundary and exposed route.
- [Infrastructure](../infrastructure.md): Compose database.
