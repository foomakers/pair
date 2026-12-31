# ADR-033: One telemetry ledger per workflow run instance

## Status

Accepted (amended 2026-12-05 — retained telemetry ledger, [#797](https://github.com/foomakers/pair/issues/797))

## Date

2026-11-21 (amended 2026-12-05)

## Context

- Story #697 (epic #641). A workflow run (`pair run <workflow>`, ADR-031) keeps everything it produces in its run directory: state, step results, logs.
- ADR-029 gave the delivery cycle one shared, append-only file, `.pair/working/telemetry/records.jsonl`, and rejected per-run files because they split a card's history.
- The workflows package reads and writes only the run directory it is given. It launches no process and knows no path outside it (ADR-031).
- The delivery cycle and its telemetry are deleted by #700 and #710. Until then both paths exist.

## Options Considered

1. Append workflow records to the ADR-029 file — one history per card; the package must write outside the run directory, and the records need the cycle's keys (`phase`, `block`, `round`, `group`), which a workflow does not have.
2. One `telemetry.jsonl` per run, in the run directory, with its own versioned shape — chosen.
3. Both: per-run file and a copy in the shared file — two writers to keep equal.

## Decision

- A workflow run with telemetry on writes `telemetry.jsonl` in its run directory. Two record types: `step` (one per execution of a step) and `run` (one closing record, the last line).
- Every record carries a schema number; incompatible changes raise it. The analysis script refuses schema numbers it cannot read. [ADR-037](adr-037-workflow-escalation.md) records the later additive fields in schema `2`.
- The format is independent of ADR-029: no shared keys are required, no record is written to `.pair/working/telemetry/records.jsonl`. ADR-029 stays in force for the delivery cycle only, until #700 removes it.
- A card's history across runs is a read concern: the analysis script (`pair-capability-analyze-workflow-runs`) reads the run directories it is given. A restarted run starts an empty file; the archived run keeps its own.
- Tokens hold `read`, `cached`, `written`, each with `source` `measured`, `estimated` or `unknown`. Sums never count `unknown` as zero.
- Allow-listed fields only, as in ADR-029: no card text, prompts or secrets.

## Amendment for retained telemetry

- The CLI and session host supply the `telemetry/` directory within the resolved `working_path` through the filesystem port. Execution files stay in the run directory.
- A persisted instance ID identifies a run from start through resume. Restart allocates a fresh ID even when it reuses the run ID. Telemetry-enabled hosts write `<run-id>--<instance-id>.jsonl`. Each ledger preserves step, supervisor and closing rows across resumes.
- Factory spend attribution commits with the step row. An opaque start ID identifies the owner of the existing token counts and duration. A later settlement attributes only its added time to the resuming start.
- An optional workflow `telemetryDirectory` names one physical child of the resolved telemetry area. The engine freezes the choice for the run and each row carries it. Standalone free-theme brainstorming uses `brainstorming` and records its workflow and normalized run ID without a card. Rooted discovery uses the flat default.
- An enabled legacy resume adopts its existing ledger under the owning run lock. Historical inventory uses persisted IDs and archive locations to establish lineage, then compares byte checksums to confirm copies. Ambiguous or live sources are reported for follow-up.
- Import keeps source bytes in the retained ledger and stores source paths, SHA-256 checksums, byte lengths and record counts in `telemetry/lineage/`. Verification compares the recorded source prefix, including after a later append. Existing standalone telemetry keeps its format and storage.
- Legacy `telemetry*.jsonl` files need proven run and card lineage. The importer reports missing identity and uses the flat retained path for historical data. Ledger fields describe existing evidence and do not determine where import writes.
- Analysis reads each proven instance once and normalizes legacy statuses and missing token fields in memory. An operator can park verified closed-run execution files after backing up the full working area and checking report parity.

## Consequences

### Benefits

- The package uses the host's filesystem port for execution state and its separately supplied ledger destination. Removing execution files preserves telemetry.
- No concurrent writers on one file when several runs execute in parallel (#678).

### Trade-offs and Limitations

- Two telemetry formats exist until #700. Reports of the old cycle and of workflow runs are not comparable record by record.
- The analyzer reads local ledgers across run instances. Fleet synchronization remains a separate capability.

## Adoption Impact

- [Workflow telemetry](../../../knowledge/guidelines/collaboration/automation/workflow-telemetry.md) documents the records, migration and parking procedure.
- ADR-029 is not superseded; #700 supersedes it when the delivery cycle is deleted.
