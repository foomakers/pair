# ADR-050: Deliver Fleet transcripts on demand with per-repository live opt-in

## Status

Accepted

## Date

2026-12-31

## Context

[#886](https://github.com/foomakers/pair/issues/886) lets maintainers read a Claude step log
from the Fleet hub. The current runner publishes state and telemetry. Claude
Code stores transcripts on the runner, and both Fleet protocol versions already
define the v1 log chunk event.

## Options Considered

- Push every transcript. Maintainers can read logs while disconnected, at the cost of collecting logs they may never open.
- Fetch every transcript on demand. Collection is limited to explicit reads, but active sessions cannot be followed as they write.
- Cache on-demand reads and allow each repository to opt into live delivery.

## Decision

- The loopback API serves the cache and queues an acquisition on a cache miss.
  A runner credential can claim requests for its own runner through
  `GET /v1/requests`. The request identifies a workflow execution. The runner resolves the local Claude session.
- A successful request poll advertises support for optional capture fields in
  the v1 log chunk event. The runner uses that capability check for live delivery.
- The runner redacts complete transcript records in context before chunking.
  Live delivery with built-in rules sends redacted appends. Project rules can
  depend on later records, so their capture waits for the step to finish. A
  rewrite begins a new capture. Local workflow state binds the active Claude
  session to the run instance, step, attempt and round.
- The runner reads large transcripts in batches, cutting built-in redaction
  batches at complete records with no open match. Oversized records are masked
  after scanning them for spans that continue into the tail. A single record
  or unresolved built-in batch over 50 MB yields only a truncation marker.
  Project regexes can depend on records outside the retained tail. The runner
  matches them against the entire extracted text in memory before keeping the
  redacted suffix. If the input exceeds Node's string limit, the runner returns
  only the marker.
- Postgres retains up to 5 MB of redacted text per cached execution under
  the event retention policy. The event stream keeps chunk metadata for replay
  accounting.

## Consequences

The proxy permits one additional authenticated runner route. The step-log read
retains the hub's loopback policy. Repositories can enable live collection
individually, and active runners can serve new on-demand reads without enabling it.

## Adoption Impact

[Architecture](../architecture.md#workflow-execution) records the new route,
local transcript boundary and cache lifecycle.
