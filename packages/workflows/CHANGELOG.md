# @pair/workflows

## 0.6.0

### Minor Changes

- [#712](https://github.com/foomakers/pair/pull/712) [`92ed98e`](https://github.com/foomakers/pair/commit/92ed98eb96b92dd00f19e5a65afbdfe75eaf01c5) Thanks [@rucka](https://github.com/rucka)! - Workflows described in YAML, first slice: `pair-cli run <workflow> --card <id>` runs a workflow file of typed steps (`implement`, `review`, `generic`) one step at a time in the card's worktree. New package `@pair/workflows` (grammar v1, one validator, step kinds, the `next` / `record` engine, the dispatch message); `pair-cli` is its host. The workflow is validated before any launch (`--dry-run` validates and launches nothing); each step returns a JSON result checked against its kind (`invalid-result`, `no-result`); a `review` that answers `ok` with a blocking finding or the verdict `changes-requested` is refused as `invalid-result`, and a `failed` review carries its verdict, reviewed head and findings; a failed step exits 1, a step that needs a person parks the run with the resume command, `--restart` starts over; the run directory holds the lock, the frozen workflow and `state.json`. Ships the `quick` workflow (it names no gate, so it validates on any Custom Gate Registry; a project copy lists its own under `with.gates`), the grammar and kind references, and a unique `Key` column in the Custom Gate Registry, whose `Key` and `Command` cells are read as Markdown writes them (inline code without its backticks, `\|` as a pipe of its cell). `pair-cli run --card <id>` with no workflow name is unchanged.

- [#722](https://github.com/foomakers/pair/pull/722) [`8c2cca0`](https://github.com/foomakers/pair/commit/8c2cca06a40739b00005d7da3768a5255208b77e) Thanks [@rucka](https://github.com/rucka)! - Add bounded workflow loops with round-aware state and telemetry, `--more-rounds` resume, and per-loop `max` configuration overrides.

- [#731](https://github.com/foomakers/pair/pull/731) [`fd51a6e`](https://github.com/foomakers/pair/commit/fd51a6e0a8c3f2ebb8795668c9cd7ad83d49ed13) Thanks [@rucka](https://github.com/rucka)! - Add workflow authoring skill and grammar discovery commands.

- [#725](https://github.com/foomakers/pair/pull/725) [`0b7b289`](https://github.com/foomakers/pair/commit/0b7b28919ae073b96477126e610af60d2122defa) Thanks [@rucka](https://github.com/rucka)! - Workflow kinds `gate`, `approval`, `merge` run by the host with no agent; key `when` and step state `skipped`; validator warnings for a `merge` without approval, review or head check; `quick` skips `fix` when the review is approved.

- [`ca7295a`](https://github.com/foomakers/pair/commit/ca7295a11c6f8ccdce9f5982cc1582496f648200) Thanks [@rucka](https://github.com/rucka)! - Run YAML workflows in a coding session with `/pair-workflow-run`. Interactive steps run in the conversation, ordinary steps use subagents, and gates, approvals and merges use the workflow host. Resume the same saved run in the session or terminal. The shared bundle validates and describes workflows and records measured or estimated session telemetry when enabled.

- [#714](https://github.com/foomakers/pair/pull/714) [`26a150b`](https://github.com/foomakers/pair/commit/26a150bd42bcb39e912bc9f9ee61536245a92402) Thanks [@rucka](https://github.com/rucka)! - Telemetry per step of a workflow run, switched on by flag: `pair-cli run <workflow> --card <id> --telemetry` writes `telemetry.jsonl` in the run directory, one record per execution of a step (identity, kind, host, engine, model, times, tokens, outcome, attempt) and one closing record whose totals are the sums of the step records. Every token count (`read`, `cached`, `written`) carries its `source`: `measured` from the engine's usage, `estimated` from the exchanged text for a host that cannot measure (a lower bound, `cached` unknown), or `unknown`. Off by default and with `--no-telemetry`; a record that cannot be written never fails a step. New read-only skill `/pair-capability-analyze-workflow-runs`: its script answers cost, time, passes, comparison and trend, each number with its origin, never comparing measured with estimated values; without a price row cost reads "not calculated". Also: `--restart` now starts over a run whose `state.json` cannot be read, and a workflow key named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is refused as unknown.

- [`4b19287`](https://github.com/foomakers/pair/commit/4b1928769ecdbbc4d060b0d030d0edd106f5d645) Thanks [@rucka](https://github.com/rucka)! - Configure when workflow agents start fresh, receive a bounded handoff or resume the previous session. Reviews default to fresh context. Add literal instructions with `prompt` and position them with `prompt-at`.

- [`cffeb6c`](https://github.com/foomakers/pair/commit/cffeb6c8b5b21bfa3b92ef344a36338e3d15cd16) Thanks [@rucka](https://github.com/rucka)! - Ship delivery and full workflows with review convergence telemetry.

- [`0f2edfb`](https://github.com/foomakers/pair/commit/0f2edfb828bf0f246a99907ae2921193a212f55d) Thanks [@rucka](https://github.com/rucka)! - workflows: `brainstorm` step kind (interactive), `each: cards` fan-out over produced Draft stories, shipped `discovery` workflow (brainstorm, then refinement per card).

- [`e9fd9b5`](https://github.com/foomakers/pair/commit/e9fd9b51c3e2444d90081b9da5ab26ab118dc0d4) Thanks [@rucka](https://github.com/rucka)! - Set `timeout-minutes` and `retries` on workflow agent steps. Process faults can be retried in the same worktree and loop round. The run state, telemetry and CLI output carry the diagnosis for each fault.

- [`f9e2703`](https://github.com/foomakers/pair/commit/f9e2703fee466ea5fdab439629e8db0fc66d081a) Thanks [@rucka](https://github.com/rucka)! - Select a workflow configuration from card labels in `pair.config.json`. An explicit `--config` wins, followed by the first matching tier in file order, the workflow configuration and the default. The CLI prints the matching tier and saves the starting labels for resume. The shipped defaults map red, yellow and green to high, medium and cheap configurations for Claude and Codex. Cards without a matching tier keep their existing configuration choice.

- [#718](https://github.com/foomakers/pair/pull/718) [`fb0887e`](https://github.com/foomakers/pair/commit/fb0887e016cb03b73bdaa55f3bd9c5a79c010160) Thanks [@rucka](https://github.com/rucka)! - Add the `fix` skill and step kind, so `pair run quick` ends with the review findings resolved. Add the step key `on-failed`, and rename the step key `uses` to `skill`.

- [`0253cbb`](https://github.com/foomakers/pair/commit/0253cbbd409f4aafd5ef272e1b31cd1a7bc97bb0) Thanks [@rucka](https://github.com/rucka)! - Use YAML workflows for card delivery. Run `pair-cli run delivery --card <id>` or leave the workflow name out when `defaultWorkflow` is configured. Move stage settings to a YAML configuration selected with `--config`. The CLI reports the replacement for retired delivery flags for one release. Workflow telemetry is recorded per step when enabled with `--telemetry`.

- [`6b31a66`](https://github.com/foomakers/pair/commit/6b31a664fb3bb27849bc098b55519e35b6f42eb4) Thanks [@rucka](https://github.com/rucka)! - Add workflow classification steps and configurable embedded classification.

- [`52422cb`](https://github.com/foomakers/pair/commit/52422cbde5162fa36eb861e654bb6b0b68dd1f0d) Thanks [@rucka](https://github.com/rucka)! - Declare step kinds as adoption files (`.pair/adoption/tech/kinds/<name>.yaml`), cited with `kind: <name>`; document how to override, extend and remove a shipped workflow. A run freezes the cited kind files.

- [`4392f9f`](https://github.com/foomakers/pair/commit/4392f9fe4ed4e62cdea3066b0f55b388a5cc0e7f) Thanks [@rucka](https://github.com/rucka)! - Implementation claims unassigned cards for the authenticated runner, including bots. Cards held by another owner are skipped unless explicitly overridden, and batches continue with other cards. Card creation and refinement no longer apply the default assignee. Pull requests and maintainer decisions still use their adopted settings.

  Workflows can assign or clear ownership per step. Workflow configuration and CLI overrides take precedence, and `pair run` prints each effective value and its source.

- [`3dc2c3c`](https://github.com/foomakers/pair/commit/3dc2c3c4258b8514d75bee9547511dbd6e71c835) Thanks [@rucka](https://github.com/rucka)! - Declare workflow escalation with `continue`, `stop` and optional card comments. Route steps using earlier statuses, inspect fired rules in telemetry, and validate a workflow with `pair-cli workflow validate`. Includes updated workflow templates, references and examples.

- [`e1f0244`](https://github.com/foomakers/pair/commit/e1f0244fded2c6af4b2a702975b442057a3bd094) Thanks [@rucka](https://github.com/rucka)! - Workflow steps support `blocked` and `needs-decision`. Resuming saved runs migrates legacy step outcomes in state and telemetry. Step kinds declare their return cases for dispatch and the kind reference. Workflow conditions can read an earlier step's status.

- [`59ad70a`](https://github.com/foomakers/pair/commit/59ad70ad056525e11295d2d6aaca3844193a8897) Thanks [@rucka](https://github.com/rucka)! - Add on-demand workflow supervisors with guarded directives and human decisions.

- [`48a3877`](https://github.com/foomakers/pair/commit/48a3877253b811d1b708322c8df60a309d1a2816) Thanks [@rucka](https://github.com/rucka)! - Add `supervisor.mode: watch`: one supervisor for the whole run with `next-event` and `note` tools, stall events before the idle kill, proactive directives, relaunch and telemetry.

- [#798](https://github.com/foomakers/pair/pull/798) [`791b821`](https://github.com/foomakers/pair/commit/791b821ad69fde0d59889cc010f0d470fabaa4fe) Thanks [@rucka](https://github.com/rucka)! - Retain workflow telemetry after execution cleanup. Resumes append to the existing instance ledger and restarts create a new ledger. The CLI inventories, imports and verifies historical ledgers, while the analyzer deduplicates retained and legacy instances using their lineage. Workflows can choose a telemetry subdirectory. Free-theme brainstorming uses `telemetry/brainstorming/`.

- [#817](https://github.com/foomakers/pair/pull/817) [`148804a`](https://github.com/foomakers/pair/commit/148804a4c71785efd124acdd4392bbcb5485da83) Thanks [@rucka](https://github.com/rucka)! - Select a reusable named capability provider map from a workflow review step. Dry-run shows the selected file and each resolved review binding before execution. Two shipped example workflows share a map so one binding edit applies to both reviews.

- [`c835416`](https://github.com/foomakers/pair/commit/c835416048a2b0a240a383f38a086d1e4bf1f442) Thanks [@rucka](https://github.com/rucka)! - Resume interrupted workflow runs automatically by stop reason: retry, credits cool-off or stay stopped, with a per-step budget. Add `--no-resume` to opt out.
  Let the CI fact read wait up to 3 minutes instead of 30 seconds when GitHub is slow.

- [#848](https://github.com/foomakers/pair/pull/848) [`b282258`](https://github.com/foomakers/pair/commit/b282258187a4e28b13d1b9951a5e71f152b7291a) Thanks [@rucka](https://github.com/rucka)! - Declare a step `prompt` as literal text or `{text|file, at}`; files resolve relative to the declaring workflow inside the project. `prompt-at` is removed: use `prompt.at`.

- [#854](https://github.com/foomakers/pair/pull/854) [`2af6bf8`](https://github.com/foomakers/pair/commit/2af6bf878833c1ba7490c68e5941cee34caf6c41) Thanks [@rucka](https://github.com/rucka)! - Workflow steps declare typed `inputs` and `outputs`. Input references and types are validated before launch, declared outputs extend the kind contract (collisions are refused) and results are held to them.

- [#855](https://github.com/foomakers/pair/pull/855) [`2a21ae4`](https://github.com/foomakers/pair/commit/2a21ae42a63674286696ac822f87b202a629952e) Thanks [@rucka](https://github.com/rucka)! - Parameterize reusable workflows: `params` (string, number, boolean) with defaults, `${params.name}` markers expanded before validation, include `with` binding the callee's params, and `pair run --param name=value` / `--params-file`. An include's `with` no longer forwards step options.

- [#852](https://github.com/foomakers/pair/pull/852) [`6bf5718`](https://github.com/foomakers/pair/commit/6bf57186f447b355ea4ca02a710a8d1e74310a51) Thanks [@rucka](https://github.com/rucka)! - Decouple workflow execution and resume from the source grammar: the parser is an edge, `validatePlan` checks any plan, and anchors, aliases and tags are refused as unsupported constructs.

### Patch Changes

- [`90d4e64`](https://github.com/foomakers/pair/commit/90d4e64e0f09ed793ce722bf54402f5d0288e3fe) Thanks [@rucka](https://github.com/rucka)! - Docs guide and example workflow for the Matt Pocock skills flow; the docs test keeps the page equal to the example file.

- [#727](https://github.com/foomakers/pair/pull/727) [`f2aa5e9`](https://github.com/foomakers/pair/commit/f2aa5e94b518f201fee411a453f50db61166de5c) Thanks [@rucka](https://github.com/rucka)! - Tell every workflow step it runs unattended in one session: no confirmations, `needs-human` only for the kind's escalations, and one commit by default for `implement`.

- [#861](https://github.com/foomakers/pair/pull/861) [`8c28026`](https://github.com/foomakers/pair/commit/8c280269efc6d2bf3ddb2c06f5f903c89fe8c76f) Thanks [@rucka](https://github.com/rucka)! - workflows: simulate routing with dry-run.

- [#862](https://github.com/foomakers/pair/pull/862) [`0fad8bc`](https://github.com/foomakers/pair/commit/0fad8bcffa52902c20b889a25d8fff52eb70c85f) Thanks [@rucka](https://github.com/rucka)! - workflows: record and explain why each `when` ran or skipped a step or include, in state, telemetry, monitor and report.
