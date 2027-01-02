# ADR-045: Fleet protocol v1

## Status

Accepted (amended 2027-01-02 — fan-out parent links)

## Date

2026-12-23 (amended 2026-12-30)

## Context

Fleet runners and the hub need a shared event contract for read-only visibility across machines. A runner may reconnect after emitting events offline. The hub needs stable identities to deduplicate replays and a cursor to track progress. [Story #878](https://github.com/foomakers/pair/issues/878)

## Options Considered

- Share raw run state and telemetry objects. This reuses local types but couples the wire format to engine changes and exports fields the hub does not need.
- Define a versioned projection with closed payload schemas. This gives runners and hubs a stable contract and requires explicit mapping from local state.

## Decision

Use the versioned projection in `apps/pair-cli/src/fleet/protocol/`. The public module exports TypeScript types, standalone draft 2020-12 JSON Schemas and a tested example for each of the 12 v1 read-only event types. Pure event and batch validators use the same schema allow-lists. See [Negotiated snapshot progress](#negotiated-snapshot-progress) for the v2 addition.

- Use the CloudEvents 1.0 envelope layout with Fleet extensions. `source` is `pair-runner/<runnerId>`. The outbox assigns a UUID at append time and preserves it on resend. The hub deduplicates by `(source, id)`.
- Track order with `pairseq`, a nonnegative safe integer that increases per runner across boots. A run is keyed by `(pairrunner, pairrepo, pairrun)`. `pairinstance` stays stable on resume and changes on restart. `pairboot` identifies the runner process. A run-scoped repo is a normalized `owner/name`. Runner lifecycle events carry empty `pairrepo`, `pairrun` and `pairinstance` values.
- Choose the highest shared version from `runner.hello.data.protocol` and the hub's supported versions. Return `unsupported-protocol` and the supported list if the intersection is empty. A new type under v1 can be ignored by old readers. Changes to closed event shapes require a mutually supported version before producers emit them.
- Send a JSON array to `POST /v1/events`, up to 500 events and 1,000,000 UTF-8 bytes inclusive. All events belong to one runner and their sequences strictly increase. Reject the entire batch if validation fails. The hub returns `{ackedSeq}` for the highest contiguous sequence it has processed and leaves the cursor unchanged on rejection.
- An unknown Fleet type with a valid envelope is discarded and counted by full type name. Its sequence still participates in validation and cursor accounting. The unknown payload is never interpreted or included in the accepted events.
- Project snapshots from `RunStateFile` and telemetry from schema-2 ledger rows. The wire schemas close both the envelope and nested payload objects and mark free text for runner-side redaction before upload. [ADR-029](adr-029-versioned-telemetry-jsonl-envelope.md), [ADR-033](adr-033-workflow-run-telemetry-file.md), [redaction #879](https://github.com/foomakers/pair/issues/879)

### Negotiated snapshot progress

[Story #885](https://github.com/foomakers/pair/issues/885) adds `pair.fleet.v2.run.snapshot`. It requires a closed `progress` object with `done`, `total` and `loops`, computed by the workflow package from the frozen workflow, saved state and available fan-out children. A runner advertises `[1, 2]` in the v1 hello and selects the snapshot type from the negotiated version. The v1 snapshot keeps its closed schema. Both versions share the v1 lifecycle events and `POST /v1/events`.

The runner sends fresh snapshots after the hello on connect or reconnect and when an outbox eviction leaves a gap at the hub cursor. Both snapshot types can advance the cursor past gaps. When no run is readable, a v2 runner instead sends an empty runner-scoped `pair.fleet.v2.runner.resync` after the retained events. It advances the cursor while preserving the hub’s last run projections. The v2 runner sends `pair.fleet.v2.run.progress` when the computed progress changes, including updates from matching fan-out children. The hub orders progress by sequence independently of run and step lifecycle events. It derives progress from projected steps when it has only v1 data.

If the negotiated version is 1 and no run is readable, the runner replays retained events and fills missing sequences through the last eviction with empty `pair.fleet.v1.telemetry.evicted` envelopes. The v1 hub already counts discarded unknown types toward the contiguous cursor. The markers carry no run identity or telemetry and leave run projections intact.

### Fan-out parent links

For [#888](https://github.com/foomakers/pair/issues/888), a v2 runner sends `pair.fleet.v2.run.parent` with the child’s saved `parentRun` alongside its snapshot or progress update. A separate event keeps the closed snapshot and progress schemas compatible with older hubs, which discard unknown types. The hub looks for the parent in the same repository, preferring the child’s runner. It links across machines only when the match is unique. A card number alone cannot identify a parent.

## Consequences

- Stable event IDs and a runner cursor let the hub handle retries and gaps without changing the identity of previously emitted events.
- A versioned schema creates a shared review point for changes to the wire format. Producers map local objects to that schema and redact marked fields.
- This change delivers the contract. The hub, runner and local run projection follow in [#882](https://github.com/foomakers/pair/issues/882), [#884](https://github.com/foomakers/pair/issues/884) and [#885](https://github.com/foomakers/pair/issues/885).

## Adoption Impact

The [architecture](../architecture.md#workflow-execution) records the protocol boundary. The Fleet Reference documents the event catalog and compatibility rules.
