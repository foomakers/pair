# Configuration of a workflow run

A configuration sets the engine, model and effort of each step of `pair run <workflow>` and can override the skill name for an individual step. One workflow runs on different engines and budgets with no edit.

## The file

`.pair/adoption/tech/configurations/<name>.yaml`; the knowledge base ships defaults with the same names. A project file replaces the knowledge-base file of the same name entirely: there is no merge.

```yaml
version: 1
name: claude-medium # equals the file name without extension
defaults: # required
  engine: claude
  model: claude-sonnet-5-6
  effort: medium
aliases: # optional; defines aliases the workflow declares
  build: { model: claude-sonnet-5-6, effort: medium }
  judge: { model: claude-opus-5-6, effort: high }
steps: # optional; an exception for one step id
  implement: { effort: high }
telemetry: true # optional; switches the run's telemetry on or off
host-command-timeout-seconds: 90
```

- Execution settings take `engine`, `model`, and `effort`. `defaults` needs `engine`.
- Set `skill` under `steps.<id>` when an agent step uses a different skill name on that engine.
- Set `assign` at the top level or under `steps.<id>` to override the [workflow's card assignment](workflow-grammar.md#card-assignment).
- A loop id under `steps` accepts `max` (a positive integer) and `assign`. The loop's `assign` applies to its child steps unless the configuration sets `assign` for a specific child under `steps.<loop>/<child>`.
- `model` is the real model id. There are no model classes.
- Same parsing rules as a workflow: YAML 1.2, no anchors, tags or duplicate keys. Unknown keys are errors.

Set `host-command-timeout-seconds` at the top level to bound a host command and its adapter retries. It accepts integers from 1 to 300 and defaults to 30 seconds. PM operations with dedicated limits use their own caps. A dry run reports the host command limit and its source. A resume uses the value from its frozen configuration.

## Aliases

The workflow declares its aliases, each with a default, and each step cites one with `alias`:

```yaml
aliases:
  build: { effort: medium }
  judge: { effort: high }
steps:
  implement: { kind: implement, alias: build }
  review: { kind: review, alias: judge }
```

- A workflow declares only as many aliases as it needs different settings. A step with no `alias` takes the configuration `defaults`.
- A step citing an undeclared alias, and a configuration alias the workflow does not declare, are errors.
- A workflow meant for any engine leaves `engine` and `model` out of its defaults: the configuration sets them.
- `quick` declares `build` (implement, fix) and `judge` (review).

## Settings of a step

Per field: configuration `steps.<id>`, then configuration `aliases.<alias>`, then the workflow's default for the alias, then configuration `defaults`. The run prints each value with its source (`step`, `alias`, `workflow`, `defaults`):

```text
review: engine=claude (alias) model=claude-opus-5-6 (alias) effort=high (alias)
```

Different engines in one run are allowed. The step's `skill` entry replaces the workflow's skill name for the resolved engine.

```yaml
steps:
  implement: { engine: codex, skill: implement-spec }
```

Validation reports an error with the skill and step if the effective name is unavailable on that engine.

## Which configuration runs

1. `--config <name|file>`
2. `pair.config.json` `workflows.<workflow>.configuration`
3. `pair.config.json` `workflows.default.configuration`
4. None: the engine from the usual cascade with its default model; the run says so.

```json
"workflows": {
  "default": { "configuration": { "claude": "claude-medium", "codex": "codex-medium" } },
  "quick": { "configuration": "claude-cheap" }
}
```

`configuration` is a name, or a map engine → name. `--engine <id>` picks that engine's entry; it never changes values inside a file. A configuration whose `defaults.engine` differs from `--engine` is refused before any launch.

## Override

`--config-override '<json>'` is deep-merged over the selected configuration, validated like a file and recorded in `state.json`. With no configuration selected, an assignment-only override can use top-level `assign`, `steps.<id>.assign`, or both. For example, `--config-override '{"assign":"none"}'` uses the run's resolved engine and overrides assignment for every step. An override that sets other configuration fields needs `defaults` with an `engine` when no configuration is selected. Use `--config-override` for model or effort changes.

## Validation

| Case                                                       | Result                       |
| ---------------------------------------------------------- | ---------------------------- |
| Unknown key, unknown field, wrong type                     | error                        |
| `aliases` names an alias the workflow does not declare     | error                        |
| A step cites an alias the workflow does not declare        | error                        |
| `steps` names an id the workflow lacks                     | warning                      |
| `model` not in the list the engine declares                | error                        |
| Engine declares no model list (every engine today)         | form check, and a warning    |
| `effort` on an engine with no effort flag                  | warning, value ignored       |
| An engine used by a step is unknown or not installed       | refused before any launch    |
| `defaults.engine` differs from `--engine`                  | error                        |

`pair run <workflow> --dry-run --config <name|file>` runs the same checks and launches nothing.

No engine declares a model list today, so a model id is checked by its form only: a misspelt id passes with a warning and fails at launch.

## Host quota pauses

Set `engine.rateLimitWaitCapMinutes` beside `engine.id` in the project's `pair.config.json`. This setting applies to every card and is read again on resume. It accepts nonnegative whole minutes, defaults to 70 and parks immediately at zero.

HTTP 429 or GraphQL `RATELIMITED` with a future reset, a quota check after a failed agent, or a `Retry-After` longer than five minutes can pause the run. Transient read failures still get bounded retries. Without a readable reset the usual error handling applies. Engine credits keep their own cool-off.

The CLI prints `waiting for rate limit reset until HH:MM` in local time. Processes sharing the main checkout read the latest reset from `.pair/working/runs/.quota/reset-at` before host calls and step launches and at least every five seconds during a wait. Running agents can finish. The wait spends no retry or card budget, causes no stall and counts once in the summary. Pair confirms uncertain writes from supported host operations by reading them back. A failed agent with unverified writes parks for human reconciliation.

If the wait exceeds the cap, unfinished cards park with the reset time. Repeat the command without `--restart` to resume. Only the remaining time applies.

## Frozen copy and resume

The run writes the effective configuration to `runs/<run-id>/configuration.yaml`. A resume uses the copy and warns when the source changed. `--reconfigure` (with `--config` and/or `--config-override`) replaces the copy; steps already `ok` are not run again. A run started with no configuration has no copy and keeps the engine default; when one resolves on resume, the run warns, and `--reconfigure` applies it.

## Run limits

Set limits on each invocation of `pair-cli run`. They apply across all cards, including parallel and nested work. The frozen configuration keeps its original settings. A token budget enables usage collection even with `--no-telemetry`.

| Option | Meaning |
| --- | --- |
| `--stop-at 2030-05-01T07:00:00Z` | Stop at an ISO timestamp with a time zone. A past time launches nothing. |
| `--max-duration 2h` | Count elapsed time from command start, including selection. |
| `--token-budget 50000` | Count fresh input, cached input and output against one positive whole-token budget. |
| `--stop-grace 30s` | Interrupt unfinished steps 30 seconds after the first limit. Use `0s` for immediate interruption. |

Durations use whole seconds (`s`), minutes (`m`) or hours (`h`). The maximum duration must be positive. Pair rejects invalid values before launch and prints the selected limits at startup.

The first limit stops new cards and steps. Running steps finish by default, so usage can exceed the budget. With a grace period, interrupted steps stay pending. A wait for a supervisor answer ends at the limit. The next start uses any result or answer already received. Open cards park with `window end` or `limit reached: budget`. The summary compares usage with the limits. It includes flagged estimates and lists unknown usage without guessing a value.

To continue, repeat the workflow, card selection and any explicit `--run-id` with fresh limits. Omit `--restart` to keep completed steps. A limit stop costs no retry.

## Shipped set

`claude-cheap`, `claude-medium`, `claude-high`, `codex-cheap`, `codex-medium`, `codex-high`: one model id per class (cheap ones below). `claude` and `codex`: base configurations, equal to the medium ones except that `claude` judges on `claude-sonnet-5-6` medium (`pair run quick --config codex`). `claude-cheap` and `codex-cheap` pick: build and fix on the lightest model (`claude-haiku-5-5`, `gpt-6-luna`), medium; judge on `claude-sonnet-5-6` / `gpt-6.1-terra`, medium. Each defines `build` and `judge`.
