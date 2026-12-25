# @pair/workflows

## 0.6.0

### Minor Changes

- [`e67c96f`](https://github.com/foomakers/pair/commit/e67c96ffe32f90f246c5a75a6f037be47c29707f) Thanks [@rucka](https://github.com/rucka)! - Workflows described in YAML, first slice: `pair-cli run <workflow> --card <id>` runs a workflow file of typed steps (`implement`, `review`, `generic`) one step at a time in the card's worktree. New package `@pair/workflows` (grammar v1, one validator, step kinds, the `next` / `record` engine, the dispatch message); `pair-cli` is its host. The workflow is validated before any launch (`--dry-run` validates and launches nothing); each step returns a JSON result checked against its kind (`invalid-result`, `no-result`); a `review` that answers `ok` with a blocking finding or the verdict `changes-requested` is refused as `invalid-result`, and a `failed` review carries its verdict, reviewed head and findings; a failed step exits 1, a step that needs a person parks the run with the resume command, `--restart` starts over; the run directory holds the lock, the frozen workflow and `state.json`. Ships the `quick` workflow (it names no gate, so it validates on any Custom Gate Registry; a project copy lists its own under `with.gates`), the grammar and kind references, and a unique `Key` column in the Custom Gate Registry, whose `Key` and `Command` cells are read as Markdown writes them (inline code without its backticks, `\|` as a pipe of its cell). `pair-cli run --card <id>` with no workflow name is unchanged.

- [`188d115`](https://github.com/foomakers/pair/commit/188d115b884d75fb8d16cf6443278d19bef25fb1) Thanks [@rucka](https://github.com/rucka)! - Add bounded workflow loops with round-aware state and telemetry, `--more-rounds` resume, and per-loop `max` configuration overrides.

- [`cb921ff`](https://github.com/foomakers/pair/commit/cb921ff99857b9bb5db37d9b3ca067991dd01acd) Thanks [@rucka](https://github.com/rucka)! - Add workflow authoring skill and grammar discovery commands.

- [`750ff20`](https://github.com/foomakers/pair/commit/750ff2066fdcb062980f10d0530756e6693f4eaa) Thanks [@rucka](https://github.com/rucka)! - Workflow kinds `gate`, `approval`, `merge` run by the host with no agent; key `when` and step state `skipped`; validator warnings for a `merge` without approval, review or head check; `quick` skips `fix` when the review is approved.

- [`2301ff6`](https://github.com/foomakers/pair/commit/2301ff6ff77e3904d4d8a868dec6955d88febfa2) Thanks [@rucka](https://github.com/rucka)! - Run YAML workflows in a coding session with `/pair-workflow-run`. Interactive steps run in the conversation, ordinary steps use subagents, and gates, approvals and merges use the workflow host. Resume the same saved run in the session or terminal. The shared bundle validates and describes workflows and records measured or estimated session telemetry when enabled.

- [`ba14e0a`](https://github.com/foomakers/pair/commit/ba14e0aa411fc326f6467382233f247bc5f06a7f) Thanks [@rucka](https://github.com/rucka)! - Telemetry per step of a workflow run, switched on by flag: `pair-cli run <workflow> --card <id> --telemetry` writes `telemetry.jsonl` in the run directory, one record per execution of a step (identity, kind, host, engine, model, times, tokens, outcome, attempt) and one closing record whose totals are the sums of the step records. Every token count (`read`, `cached`, `written`) carries its `source`: `measured` from the engine's usage, `estimated` from the exchanged text for a host that cannot measure (a lower bound, `cached` unknown), or `unknown`. Off by default and with `--no-telemetry`; a record that cannot be written never fails a step. New read-only skill `/pair-capability-analyze-workflow-runs`: its script answers cost, time, passes, comparison and trend, each number with its origin, never comparing measured with estimated values; without a price row cost reads "not calculated". Also: `--restart` now starts over a run whose `state.json` cannot be read, and a workflow key named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is refused as unknown.

- [`1a3d655`](https://github.com/foomakers/pair/commit/1a3d655b98d54558ec39bbc1183f28329b091c6c) Thanks [@rucka](https://github.com/rucka)! - Configure when workflow agents start fresh, receive a bounded handoff or resume the previous session. Reviews default to fresh context. Add literal instructions with `prompt` and position them with `prompt-at`.

- [`f05f474`](https://github.com/foomakers/pair/commit/f05f47463c9c4e9a08345cc5cde1c111758d0b7c) Thanks [@rucka](https://github.com/rucka)! - Ship delivery and full workflows with review convergence telemetry.

- [`e532956`](https://github.com/foomakers/pair/commit/e5329560df6040d9d96f065f16b2478115e8112b) Thanks [@rucka](https://github.com/rucka)! - workflows: `brainstorm` step kind (interactive), `each: cards` fan-out over produced Draft stories, shipped `discovery` workflow (brainstorm, then refinement per card).

- [`385eef3`](https://github.com/foomakers/pair/commit/385eef3473fad75c00c14e6e99c20b3aaac90044) Thanks [@rucka](https://github.com/rucka)! - Set `timeout-minutes` and `retries` on workflow agent steps. Process faults can be retried in the same worktree and loop round. The run state, telemetry and CLI output carry the diagnosis for each fault.

- [`727b926`](https://github.com/foomakers/pair/commit/727b92664073f9d169fd316a3345e6907c2b895b) Thanks [@rucka](https://github.com/rucka)! - Select a workflow configuration from card labels in `pair.config.json`. An explicit `--config` wins, followed by the first matching tier in file order, the workflow configuration and the default. The CLI prints the matching tier and saves the starting labels for resume. The shipped defaults map red, yellow and green to high, medium and cheap configurations for Claude and Codex. Cards without a matching tier keep their existing configuration choice.

- [`a40a647`](https://github.com/foomakers/pair/commit/a40a647a0bd399e9cb6c0312ea746ddd699f6b40) Thanks [@rucka](https://github.com/rucka)! - Add the `fix` skill and step kind, so `pair run quick` ends with the review findings resolved. Add the step key `on-failed`, and rename the step key `uses` to `skill`.

- [`c0acb1e`](https://github.com/foomakers/pair/commit/c0acb1eee7d745f220efe025031f0994326b2377) Thanks [@rucka](https://github.com/rucka)! - Use YAML workflows for card delivery. Run `pair-cli run delivery --card <id>` or leave the workflow name out when `defaultWorkflow` is configured. Move stage settings to a YAML configuration selected with `--config`. The CLI reports the replacement for retired delivery flags for one release. Workflow telemetry is recorded per step when enabled with `--telemetry`.

- [`fa7960e`](https://github.com/foomakers/pair/commit/fa7960e841ce9e615b3cf8850917599db1064800) Thanks [@rucka](https://github.com/rucka)! - Add workflow classification steps and configurable embedded classification.

- [`76c7658`](https://github.com/foomakers/pair/commit/76c76588a5b01c19b80156d5c4bffe0a6d3d78b2) Thanks [@rucka](https://github.com/rucka)! - Declare step kinds as adoption files (`.pair/adoption/tech/kinds/<name>.yaml`), cited with `kind: <name>`; document how to override, extend and remove a shipped workflow. A run freezes the cited kind files.

- [`092b6c3`](https://github.com/foomakers/pair/commit/092b6c3e47a36cdcfdaefa96310c8d94535c57ea) Thanks [@rucka](https://github.com/rucka)! - Implementation claims unassigned cards for the authenticated runner, including bots. Cards held by another owner are skipped unless explicitly overridden, and batches continue with other cards. Card creation and refinement no longer apply the default assignee. Pull requests and maintainer decisions still use their adopted settings.

  Workflows can assign or clear ownership per step. Workflow configuration and CLI overrides take precedence, and `pair run` prints each effective value and its source.

- [`93c2702`](https://github.com/foomakers/pair/commit/93c27022e4542c7ba5c6fbd2ce29c7d598ceb781) Thanks [@rucka](https://github.com/rucka)! - Declare workflow escalation with `continue`, `stop` and optional card comments. Route steps using earlier statuses, inspect fired rules in telemetry, and validate a workflow with `pair-cli workflow validate`. Includes updated workflow templates, references and examples.

- [`de639ec`](https://github.com/foomakers/pair/commit/de639ec0f8fe88c2b234dd335d07d40444bd1e21) Thanks [@rucka](https://github.com/rucka)! - Workflow steps support `blocked` and `needs-decision`. Resuming saved runs migrates legacy step outcomes in state and telemetry. Step kinds declare their return cases for dispatch and the kind reference. Workflow conditions can read an earlier step's status.

- [`41cfea0`](https://github.com/foomakers/pair/commit/41cfea072a51becc2b5e7dc16c87eeffb3d12bc5) Thanks [@rucka](https://github.com/rucka)! - Add on-demand workflow supervisors with guarded directives and human decisions.

- [`c802235`](https://github.com/foomakers/pair/commit/c802235e2987dc68f2e297629764ffe1ffdf3ed9) Thanks [@rucka](https://github.com/rucka)! - Add `supervisor.mode: watch`: one supervisor for the whole run with `next-event` and `note` tools, stall events before the idle kill, proactive directives, relaunch and telemetry.

- [`42ef4d1`](https://github.com/foomakers/pair/commit/42ef4d1fc994067b89d435742c92ecbc2ebfa17a) Thanks [@rucka](https://github.com/rucka)! - Retain workflow telemetry after execution cleanup. Resumes append to the existing instance ledger and restarts create a new ledger. The CLI inventories, imports and verifies historical ledgers, while the analyzer deduplicates retained and legacy instances using their lineage. Workflows can choose a telemetry subdirectory. Free-theme brainstorming uses `telemetry/brainstorming/`.

- [`0521462`](https://github.com/foomakers/pair/commit/0521462bb5608fbbe58f9e06226eb96bedcd2e04) Thanks [@rucka](https://github.com/rucka)! - Select a reusable named capability provider map from a workflow review step. Dry-run shows the selected file and each resolved review binding before execution. Two shipped example workflows share a map so one binding edit applies to both reviews.

- [`f8ed81a`](https://github.com/foomakers/pair/commit/f8ed81a44c76704184ccb2ab5357c3c12e3b09fa) Thanks [@rucka](https://github.com/rucka)! - Resume interrupted workflow runs automatically by stop reason: retry, credits cool-off or stay stopped, with a per-step budget. Add `--no-resume` to opt out.
  Let the CI fact read wait up to 3 minutes instead of 30 seconds when GitHub is slow.

- [`cf23b75`](https://github.com/foomakers/pair/commit/cf23b7566e63ac4e5ddcbfdd9706e83610b6977c) Thanks [@rucka](https://github.com/rucka)! - Declare a step `prompt` as literal text or `{text|file, at}`; files resolve relative to the declaring workflow inside the project. `prompt-at` is removed: use `prompt.at`.

- [`65f6900`](https://github.com/foomakers/pair/commit/65f6900705f83eb389ac4ac6d252c02360740fef) Thanks [@rucka](https://github.com/rucka)! - Workflow steps declare typed `inputs` and `outputs`. Input references and types are validated before launch, declared outputs extend the kind contract (collisions are refused) and results are held to them.

- [`ae4c093`](https://github.com/foomakers/pair/commit/ae4c093208cae29e82e7045f4683307ab77417ba) Thanks [@rucka](https://github.com/rucka)! - Parameterize reusable workflows: `params` (string, number, boolean) with defaults, `${params.name}` markers expanded before validation, include `with` binding the callee's params, and `pair run --param name=value` / `--params-file`. An include's `with` no longer forwards step options.

- [`db08f1f`](https://github.com/foomakers/pair/commit/db08f1f4ca2171023ab7f5c8a1de3f86c38e2da6) Thanks [@rucka](https://github.com/rucka)! - Decouple workflow execution and resume from the source grammar: the parser is an edge, `validatePlan` checks any plan, and anchors, aliases and tags are refused as unsupported constructs.

### Patch Changes

- [`94c27dd`](https://github.com/foomakers/pair/commit/94c27dd3c1d144d7adeacf9a76cd5365baa054c4) Thanks [@rucka](https://github.com/rucka)! - Docs guide and example workflow for the Matt Pocock skills flow; the docs test keeps the page equal to the example file.

- [`caa7739`](https://github.com/foomakers/pair/commit/caa773909193fab026abf3ee7bb4f857b25403bd) Thanks [@rucka](https://github.com/rucka)! - Tell every workflow step it runs unattended in one session: no confirmations, `needs-human` only for the kind's escalations, and one commit by default for `implement`.

- [`6988dfe`](https://github.com/foomakers/pair/commit/6988dfe638c8111d5cc682269addde823e4163a2) Thanks [@rucka](https://github.com/rucka)! - workflows: simulate routing with dry-run.

- [`1689043`](https://github.com/foomakers/pair/commit/1689043a14204864c4c66a082ec42827d3390c7c) Thanks [@rucka](https://github.com/rucka)! - workflows: record and explain why each `when` ran or skipped a step or include, in state, telemetry, monitor and report.

- [`d79746c`](https://github.com/foomakers/pair/commit/d79746cdca343711ce098d41bdccef481576be1c) Thanks [@rucka](https://github.com/rucka)! - Move shipped Claude configurations, docs and examples to `claude-opus-5-6` and `claude-sonnet-5-6`.
