# Telemetry of a workflow run

A workflow run can record, per step, how long it took, the tokens it used and how it ended. It is off by default.

```bash
pair-cli run quick --card 627 --telemetry
```

The key `telemetry` of the run's [configuration](workflow-configuration.md) switches it on or off; a flag overrides the key. `--no-telemetry` switches it off for one run. Switching it off changes nothing else: the run state never depends on telemetry. A record that cannot be written never fails a step: the run says so once and goes on.

## The file

Each enabled run instance writes JSON lines to `<working_path>/telemetry/<run-id>--<instance-id>.jsonl`. The default working area is `.pair/working`. State, frozen configuration, locks, results and logs stay in the run directory.

Each line is a complete JSON object. The ledger contains a sequence of objects with no shared root. Schema `2` uses camelCase for multiword fields, such as `startedAt`, `durationMs` and `telemetryDirectory`.

Resume keeps the persisted instance ID and writes to the same ledger. Restart creates a new instance and keeps the previous ledger available. The session host restarts through `workflow.mjs start <workflow> --card <id> --engine <engine> --restart` after releasing the prior lease with `stop`.

Workflows may set `telemetryDirectory` to one safe directory name. The host freezes that value on start and writes under `telemetry/<telemetryDirectory>/` on the first enabled record. Rows include the configured value. Standard card runs and the shipped `discovery` workflow use the flat layout by default.

The standalone brainstorming skill can enable recording for a free theme. Its runtime stores `brainstorm-<theme-slug>--<instance-id>.jsonl` under `telemetry/brainstorming/`. These entries identify `brainstorm` as the workflow and omit card attribution. The existing Markdown handoff remains in its regular location.

### One record per execution of a step

A step that runs again (a resume after a failure) has one record per execution. A card held before the step starts produces no step record or attempt increment.

| Field                        | Content                                              |
| ---------------------------- | ---------------------------------------------------- |
| `type`                       | `step`                                               |
| `schema`                     | `2`. The version of the record format (ADR-033).     |
| `run`, `workflow`, `card`    | The run id, the workflow name, the card.             |
| `step`, `kind`, `uses`       | The step, its kind, the skill it ran.                |
| `host`                       | `pair-run` or `session`.                             |
| `engine`, `model`, `effort`  | The ones the step launched with. `model` and `effort` are absent when none was set. |
| `startedAt`, `durationMs`    | When it started, how long it took.                   |
| `tokens`                     | See [Tokens](#tokens).                               |
| `estimate`                   | `lower-bound-from-text`, only when a token entry is estimated. |
| `status`, `reason`           | The outcome of the step.                             |
| `escalate`                   | `{ status, do }` for an explicit rule that fired.     |
| `attempt`                    | The execution number of this step in the run.        |
| `round`                      | The loop round, present for an inner step.           |

An exhausted loop adds a `step` record with `kind: loop`, `engine: pair`, `status: exhausted` and the round that reached the limit. It records zero tokens and duration, and contributes no execution to the run totals. Fired rules and engine exhaustion are additive to schema `2`.

### One closing record per ending

The host writes a closing record on `done`, `failed`, `parked` or `skipped`. A held card closes the invocation as `skipped` and can resume after release. An enabled resume retains previous endings and records the next one. Supervisor rows preserve time and usage for interventions.

A telemetry-disabled resume appends a `reopen` row when an existing retained ledger ends in a closing. The analyzer then reports the run as open and preserves its closing history. Reopen rows carry the run identity and add no time or token usage.

| Field                     | Content                                                   |
| ------------------------- | --------------------------------------------------------- |
| `type`                    | `run`                                                     |
| `schema`                  | `2`. The version of the record format (ADR-033).          |
| `run`, `workflow`, `card` | The same identity as the step records.                    |
| `status`                  | `done`, `failed`, `parked` or `skipped`.                  |
| `durationMs`, `tokens`    | The sums of the step records, never a separate measurement. |
| `steps`                   | The number of step executions.                            |

## Tokens

```json
{
  "tokens": {
    "read": { "value": 163531, "source": "measured" },
    "cached": { "value": 5378655, "source": "measured" },
    "written": { "value": 25924, "source": "measured" }
  }
}
```

Three entries, always: `read` (fresh input), `cached` (input served from the cache), `written` (output). Each has a `source`. No number comes without its origin.

| Source      | Meaning                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------- |
| `measured`  | Read from the usage the engine reports. `pair-cli run` measures.                          |
| `estimated` | A host that cannot measure: a quarter of the characters, rounded up. `read` from the message sent to the step, `written` from the agent's final message. |
| `unknown`   | Not known: `value` is `null`. `cached` cannot be estimated from text.                     |

An estimate is a lower bound: the text does not show file reads, tool calls or reasoning. The record says so with `estimate: "lower-bound-from-text"`.

A sum is `estimated` when any summed entry is. Unknown entries are never counted as zero: the sum lists the executions it leaves out, as `"unknown": ["review#1"]` (step and attempt).

No cost in currency is stored in a record.

## Reading the runs

For consumers that expect a single JSON document, run the installed workflow capability's history reader from the project checkout and replace the example run ID:

```bash
node .claude/skills/pair-capability-workflow/scripts/workflow.mjs telemetry read --run quick-627
```

The root object has `instances` (each with an `instance` ID and its `rows`) and `issues` (reported read or lineage problems). Omit `--run` for all available runs. The reader leaves the ledger files intact.

The skill `/pair-capability-analyze-workflow-runs` reports cost, time, passes, comparisons and trends. It reads flat and configured retained ledgers alongside available legacy history. Use `--card <id>` for card-associated history or `--workflow brainstorm` for free-theme brainstorming. Use `--runs <dir>` to restrict analysis to a legacy tree or `--working <dir>` to analyze a different working area. Legacy statuses and missing token measurements are normalized in memory. Reports identify restarts and reconstructed history separately.

Cost needs a price table, kept by hand: per million tokens, per model.

```json
{ "claude-fable-5-2": { "read": 0, "cached": 0, "written": 0 } }
```

Prices are never invented or downloaded. Without a row for the model, tokens are reported and cost reads "not calculated".

## Migrate and verify history

1. Resolve the project's `working_path`. Create a backup of the entire directory outside it. Include hidden paths such as `.parking/`. Restore into a temporary directory, compare it with the source, and record the backup checksum before importing. If any execution file changes during the comparison, take a fresh backup in a quiet interval.
2. From the main checkout, set `runtime` to the installed workflow capability's `scripts/workflow.mjs`. Set `working` to the working area and `archive` to a ZIP of historical runs from the same project. Repeat `--source` for more directories or ZIPs. Use `--runs` if the legacy execution tree is elsewhere.

   ```bash
   node "$runtime" telemetry inventory --working "$working" --source "$archive"
   node "$runtime" telemetry import --working "$working" --source "$archive"
   node "$runtime" telemetry import --working "$working" --source "$archive"
   node "$runtime" telemetry verify --working "$working" --source "$archive"
   ```

3. Keep the four reports. Inventory is the dry run. The second import should show `imported: 0`. Verify that `skipped` is zero for the sources to be parked. Review every live, unreadable, conflicting or mismatched entry and keep its execution tree accessible until it verifies. Verification reconciles the source checksum, byte length, record count and lineage against the retained file.
4. Compare existing `records.jsonl`, `session.jsonl` and other standalone telemetry with the restored backup. Run the analyzer and save a report for the planned closed-card selection. Keep the verified backup and source ledgers available through validation.

## Routing decisions

A step with a `when` records why it ran or was skipped, in `state.json` under `decisions` (by step id, append-only) and, with telemetry on, as an optional `decision` field of its `step` row (a step passed over by `when` gets a `skipped` row with no tokens, not counted in the run totals). It holds the loop `round`, the `attempt`, the outcome (`true`, `false` or `unknown`) and the predicate tree with each leaf's result. An output leaf names the producer, the field and the value seen, or `missing` with the reason (`producer skipped`, `field absent`). Only declared card keys and declared scalar outputs are recorded; strings are cut at 80 characters with an `…` marker. Decisions are read back on resume, never recomputed. An include skipped by its `when` records one decision (on its entry step); each skipped member names the include and that decision. A retried step keeps one decision per attempt. The monitor (skip detail) and `analyze.mjs decisions` show the same one-line text. The field is additive: no schema bump.

## Park closed-card execution files

1. Confirm the card is closed and the run has no active lock. Collect its execution directories from the main checkout. Leave open-card directories accessible for resume.
2. Create `<working_path>/.parking/<archive>.zip` with paths relative to the execution root. Test the ZIP, extract it into a temporary directory and compare each selected tree. Record the archive checksum and its path mapping. The project's default `.pair/working/.parking/` is Git-ignored.
3. Remove only the verified execution trees. Read the analyzer report again with the same options and compare it with the earlier report. Resume an open fixture to confirm its state is still accessible.
4. To recover, extract into a temporary directory, validate the archive checksum and move the execution tree back to its original path when that path is free. Preserve the retained telemetry and its lineage directory.
