# @pair/pair-cli

## 0.6.0-pre.5

### Minor Changes

- [#632](https://github.com/foomakers/pair/pull/632) [`a59fcf4`](https://github.com/foomakers/pair/commit/a59fcf43294049974b305176c0fd43c71cd3399f) Thanks [@rucka](https://github.com/rucka)! - delivery cycle: owner-approved correction of a wrong sealed oracle (`cycle-state approve-correction`, host-verified maintainer approval routed through the existing successor seal) and a preparation-failure report (refusal, worktree/branch, local vs pushed state, PR, recovery) on console and in the run directory.

- [`8619095`](https://github.com/foomakers/pair/commit/86190950e8446665631a370f431a1a52bb4b72d4) Thanks [@rucka](https://github.com/rucka)! - Share pair-next's adoption-driven control-state resolver with pair run. Ship the resolver in installed skills and the CLI bundle; preserve mapped-state precedence, DoR diagnostics, and out-of-process reporting.

- [`7c0ed20`](https://github.com/foomakers/pair/commit/7c0ed2063de43270c8175c722a55378bdf040e6b) Thanks [@rucka](https://github.com/rucka)! - Workflow profiles now resolve per-stage engines, models, effort and context across `pair run` and in-session skills. `run.defaults` and `run.agents` provide general and per-engine defaults beneath profile settings; runner commands and arguments are passed literally.

  Default profiles may be selected per execution engine. Host-gap remedies preserve the selected profile and compatible engine settings.

  Fresh dataset installs include six Claude/Codex profiles and seed per-engine medium defaults. Existing project config and customized profiles are preserved on install/update.

- [#651](https://github.com/foomakers/pair/pull/651) [`8f0ad50`](https://github.com/foomakers/pair/commit/8f0ad50bcd94a3bfb886871fa47970840ba776af) Thanks [@rucka](https://github.com/rucka)! - Record opt-in local per-stage and terminal-card delivery telemetry, including observed engine usage, timing, outcomes, retries, and interventions. Count Claude and Pi cache-write input and retain measured Pi reasoning without double counting output. Capture Pi session ids from session-header events. Add run flags and an adoption setting with explicit flag precedence. Add a report with per-engine mean, median, and standard deviation for rounds, time, and wasted-token share. Keep telemetry out of published assets.

- [`fba7b66`](https://github.com/foomakers/pair/commit/fba7b66a45d647db1cccfbd07c4d7564eae03901) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: process faults never block a run. Stop catalogue (class + scripted resume), publish-time contract identity check, process faults exempt from card budgets, `cycle-state.mjs reset-group`, driver auto-recovery (dirty stash, base sync by merge, dead dispatch, idle timeout, seal-not-pushed, gate flake). Part of [#641](https://github.com/foomakers/pair/issues/641).

  Publish refusals carry a typed `processFault`; `resolve` bounds process retries by `autoRecoveryRounds`; `base-sync --dir` guards the latest seal from the run directory and custody's `parent-not-base` names the sync step.

- [`dc26c52`](https://github.com/foomakers/pair/commit/dc26c52cfdcfca16d6baebfd0e5def9c843ce1ac) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: a maintainer's verified decision comment resumes a parked run ([#647](https://github.com/foomakers/pair/issues/647)). `cycle-state.mjs decisions` reads the card's and the PR's comments (one fenced `maintainer-decision` JSON block, parsed rigidly) and accepts only the adopted maintainer, authenticated by the host; `resolve` names every stop's `block` and consumes the newest decision for it (`decide`, `amend`, `override`, `reset`) — no `supersede` chain, no head move. Custody overrides are derived from verified override comments; a reset re-seals through the independent seal path. A finding overlapping a recorded decision parks `decision-conflict` before any preparation; a missing policy is read fail-closed, recorded as a contract assumption and an Assumption comment on the card. `pair run` picks decisions up before every resolve and prints the decision block. Breaking: `--maintainer` is no longer accepted by `apply-scope-decisions` and `approve-correction`.

- [#712](https://github.com/foomakers/pair/pull/712) [`92ed98e`](https://github.com/foomakers/pair/commit/92ed98eb96b92dd00f19e5a65afbdfe75eaf01c5) Thanks [@rucka](https://github.com/rucka)! - Workflows described in YAML, first slice: `pair-cli run <workflow> --card <id>` runs a workflow file of typed steps (`implement`, `review`, `generic`) one step at a time in the card's worktree. New package `@pair/workflows` (grammar v1, one validator, step kinds, the `next` / `record` engine, the dispatch message); `pair-cli` is its host. The workflow is validated before any launch (`--dry-run` validates and launches nothing); each step returns a JSON result checked against its kind (`invalid-result`, `no-result`); a `review` that answers `ok` with a blocking finding or the verdict `changes-requested` is refused as `invalid-result`, and a `failed` review carries its verdict, reviewed head and findings; a failed step exits 1, a step that needs a person parks the run with the resume command, `--restart` starts over; the run directory holds the lock, the frozen workflow and `state.json`. Ships the `quick` workflow (it names no gate, so it validates on any Custom Gate Registry; a project copy lists its own under `with.gates`), the grammar and kind references, and a unique `Key` column in the Custom Gate Registry, whose `Key` and `Command` cells are read as Markdown writes them (inline code without its backticks, `\|` as a pipe of its cell). `pair-cli run --card <id>` with no workflow name is unchanged.

- [`65e3850`](https://github.com/foomakers/pair/commit/65e3850d23fe31320b914b19b4098fd343612006) Thanks [@rucka](https://github.com/rucka)! - `pair run` telemetry traces every step live ([#661](https://github.com/foomakers/pair/issues/661)): a `start` record before each stage spawns, an `end` with outcome, cause, duration, tokens, effective model/effort/context and cost (tokens × the price table in `automation.md` `## Telemetry`, else `not measured`), run events (`recovery-round`, `park`, `halt`, `pr-opened`), one `end` on a signal or crash, and a synthetic `lost` end for orphan stages of a dead pid at the next run. The `card` record lists each stage and totals per runner and per model across runs. `telemetry:report` is per-card by default and takes `--by run|runner|model|step|epic|engine`. Schema versioned (`schema: 2`); legacy `stage` records read as `end`.

- [`24b801b`](https://github.com/foomakers/pair/commit/24b801b138b84ad4288e94e5608fcb3976f0b575) Thanks [@rucka](https://github.com/rucka)! - Record manual in-session delivery steps (`pair-cli telemetry step|card`, `source: manual`) and correct the card outcome; card spend split by source, overlap counted once.

- [#722](https://github.com/foomakers/pair/pull/722) [`8c2cca0`](https://github.com/foomakers/pair/commit/8c2cca06a40739b00005d7da3768a5255208b77e) Thanks [@rucka](https://github.com/rucka)! - Add bounded workflow loops with round-aware state and telemetry, `--more-rounds` resume, and per-loop `max` configuration overrides.

- [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7) Thanks [@rucka](https://github.com/rucka)! - Workflow runs take a configuration: engine, model id and effort per step, chosen with `--config`, the `workflows` key of `pair.config.json` or `--config-override`, frozen in the run (`--reconfigure` replaces it). A workflow declares `aliases` (default engine, model, effort) that its steps cite with `alias`; a configuration defines them (`quick`: `build`, `judge`). Eight shipped configurations (six profile equivalents, base `claude` and `codex`); the key `telemetry`. The analysis script reads one run with `--run` even when another is unreadable, lists unknown token entries in a cost, and a failed run resumed without telemetry loses its closing record. A workflow run needs no `--autonomous`: the engine always runs with its own bypass arguments and only an escalation stops it; the flag is accepted and has no effect. The host sets the card's board state from the step kind through the adopted state mapping (implement, fix: In Progress; review: Review); the step key `state: <macrostate>|none` overrides it; the write is the adapter's membership, a read that confirms it, then the Status field read back; a failed write is a warning.

- [`c976d47`](https://github.com/foomakers/pair/commit/c976d473a669417fe72a4c61fcf75af497a0e15e) Thanks [@rucka](https://github.com/rucka)! - Run repository, user and plugin skills in workflow steps. Configure the skill name per step and engine, and pass text arguments through the engine's invocation format.

- [`077a99e`](https://github.com/foomakers/pair/commit/077a99ef98173c6d06b8079a7cbc08a19a75957f) Thanks [@rucka](https://github.com/rucka)! - Run the YAML refinement workflow on selected cards with prerequisite scheduling, configurable parallelism, resumable outcomes and tracker read-back. Retire the Claude Code refinement batch script.

- [#725](https://github.com/foomakers/pair/pull/725) [`0b7b289`](https://github.com/foomakers/pair/commit/0b7b28919ae073b96477126e610af60d2122defa) Thanks [@rucka](https://github.com/rucka)! - Workflow kinds `gate`, `approval`, `merge` run by the host with no agent; key `when` and step state `skipped`; validator warnings for a `merge` without approval, review or head check; `quick` skips `fix` when the review is approved.

- [`ca7295a`](https://github.com/foomakers/pair/commit/ca7295a11c6f8ccdce9f5982cc1582496f648200) Thanks [@rucka](https://github.com/rucka)! - Run YAML workflows in a coding session with `/pair-workflow-run`. Interactive steps run in the conversation, ordinary steps use subagents, and gates, approvals and merges use the workflow host. Resume the same saved run in the session or terminal. The shared bundle validates and describes workflows and records measured or estimated session telemetry when enabled.

- [#714](https://github.com/foomakers/pair/pull/714) [`26a150b`](https://github.com/foomakers/pair/commit/26a150bd42bcb39e912bc9f9ee61536245a92402) Thanks [@rucka](https://github.com/rucka)! - Telemetry per step of a workflow run, switched on by flag: `pair-cli run <workflow> --card <id> --telemetry` writes `telemetry.jsonl` in the run directory, one record per execution of a step (identity, kind, host, engine, model, times, tokens, outcome, attempt) and one closing record whose totals are the sums of the step records. Every token count (`read`, `cached`, `written`) carries its `source`: `measured` from the engine's usage, `estimated` from the exchanged text for a host that cannot measure (a lower bound, `cached` unknown), or `unknown`. Off by default and with `--no-telemetry`; a record that cannot be written never fails a step. New read-only skill `/pair-capability-analyze-workflow-runs`: its script answers cost, time, passes, comparison and trend, each number with its origin, never comparing measured with estimated values; without a price row cost reads "not calculated". Also: `--restart` now starts over a run whose `state.json` cannot be read, and a workflow key named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is refused as unknown.

- [`4b19287`](https://github.com/foomakers/pair/commit/4b1928769ecdbbc4d060b0d030d0edd106f5d645) Thanks [@rucka](https://github.com/rucka)! - Configure when workflow agents start fresh, receive a bounded handoff or resume the previous session. Reviews default to fresh context. Add literal instructions with `prompt` and position them with `prompt-at`.

- [`817c5dd`](https://github.com/foomakers/pair/commit/817c5dd1a6f561cb42502894a4b8daadb3fcce38) Thanks [@rucka](https://github.com/rucka)! - Run delivery workflows over a root and configure a default workflow. Migrate legacy loop invocations to `pair run delivery --root <epic>`; removed loop flags and the `pair-loop` skill are no longer supported.

- [`0f2edfb`](https://github.com/foomakers/pair/commit/0f2edfb828bf0f246a99907ae2921193a212f55d) Thanks [@rucka](https://github.com/rucka)! - workflows: `brainstorm` step kind (interactive), `each: cards` fan-out over produced Draft stories, shipped `discovery` workflow (brainstorm, then refinement per card).

- [`e9fd9b5`](https://github.com/foomakers/pair/commit/e9fd9b51c3e2444d90081b9da5ab26ab118dc0d4) Thanks [@rucka](https://github.com/rucka)! - Set `timeout-minutes` and `retries` on workflow agent steps. Process faults can be retried in the same worktree and loop round. The run state, telemetry and CLI output carry the diagnosis for each fault.

- [`ad671ad`](https://github.com/foomakers/pair/commit/ad671ade5e7894e631448228cb1629a756d54dc6) Thanks [@rucka](https://github.com/rucka)! - Run steps with no `needs` between them at once: a step waits for the steps it names in `needs`, else for the previous step in file order. Read-only steps (`review`, `approval`) may overlap; a step that writes the worktree may not overlap another step. Linear workflows run as before.

- [`f9e2703`](https://github.com/foomakers/pair/commit/f9e2703fee466ea5fdab439629e8db0fc66d081a) Thanks [@rucka](https://github.com/rucka)! - Select a workflow configuration from card labels in `pair.config.json`. An explicit `--config` wins, followed by the first matching tier in file order, the workflow configuration and the default. The CLI prints the matching tier and saves the starting labels for resume. The shipped defaults map red, yellow and green to high, medium and cheap configurations for Claude and Codex. Cards without a matching tier keep their existing configuration choice.

- [#718](https://github.com/foomakers/pair/pull/718) [`fb0887e`](https://github.com/foomakers/pair/commit/fb0887e016cb03b73bdaa55f3bd9c5a79c010160) Thanks [@rucka](https://github.com/rucka)! - Add the `fix` skill and step kind, so `pair run quick` ends with the review findings resolved. Add the step key `on-failed`, and rename the step key `uses` to `skill`.

- [`0253cbb`](https://github.com/foomakers/pair/commit/0253cbbd409f4aafd5ef272e1b31cd1a7bc97bb0) Thanks [@rucka](https://github.com/rucka)! - Use YAML workflows for card delivery. Run `pair-cli run delivery --card <id>` or leave the workflow name out when `defaultWorkflow` is configured. Move stage settings to a YAML configuration selected with `--config`. The CLI reports the replacement for retired delivery flags for one release. Workflow telemetry is recorded per step when enabled with `--telemetry`.

- [`d93b9f2`](https://github.com/foomakers/pair/commit/d93b9f2fdb0feaef4b2bb3d1111830f7e8946a6d) Thanks [@rucka](https://github.com/rucka)! - workflows: optional `fix-tdd` variant of fix (test-first: prepare, validate, seal, green) with a `seal-check` gate that fails naming a sealed test file changed after the seal; adds skills `pair-workflow-fix-tdd-prepare` and `pair-workflow-fix-tdd-validate`.

- [`6b31a66`](https://github.com/foomakers/pair/commit/6b31a664fb3bb27849bc098b55519e35b6f42eb4) Thanks [@rucka](https://github.com/rucka)! - Add workflow classification steps and configurable embedded classification.

- [`52422cb`](https://github.com/foomakers/pair/commit/52422cbde5162fa36eb861e654bb6b0b68dd1f0d) Thanks [@rucka](https://github.com/rucka)! - Declare step kinds as adoption files (`.pair/adoption/tech/kinds/<name>.yaml`), cited with `kind: <name>`; document how to override, extend and remove a shipped workflow. A run freezes the cited kind files.

- [`4392f9f`](https://github.com/foomakers/pair/commit/4392f9fe4ed4e62cdea3066b0f55b388a5cc0e7f) Thanks [@rucka](https://github.com/rucka)! - Implementation claims unassigned cards for the authenticated runner, including bots. Cards held by another owner are skipped unless explicitly overridden, and batches continue with other cards. Card creation and refinement no longer apply the default assignee. Pull requests and maintainer decisions still use their adopted settings.

  Workflows can assign or clear ownership per step. Workflow configuration and CLI overrides take precedence, and `pair run` prints each effective value and its source.

- [`3dc2c3c`](https://github.com/foomakers/pair/commit/3dc2c3c4258b8514d75bee9547511dbd6e71c835) Thanks [@rucka](https://github.com/rucka)! - Declare workflow escalation with `continue`, `stop` and optional card comments. Route steps using earlier statuses, inspect fired rules in telemetry, and validate a workflow with `pair-cli workflow validate`. Includes updated workflow templates, references and examples.

- [`e1f0244`](https://github.com/foomakers/pair/commit/e1f0244fded2c6af4b2a702975b442057a3bd094) Thanks [@rucka](https://github.com/rucka)! - Workflow steps support `blocked` and `needs-decision`. Resuming saved runs migrates legacy step outcomes in state and telemetry. Step kinds declare their return cases for dispatch and the kind reference. Workflow conditions can read an earlier step's status.

- [`59ad70a`](https://github.com/foomakers/pair/commit/59ad70ad056525e11295d2d6aaca3844193a8897) Thanks [@rucka](https://github.com/rucka)! - Add on-demand workflow supervisors with guarded directives and human decisions.

- [`48a3877`](https://github.com/foomakers/pair/commit/48a3877253b811d1b708322c8df60a309d1a2816) Thanks [@rucka](https://github.com/rucka)! - Add `supervisor.mode: watch`: one supervisor for the whole run with `next-event` and `note` tools, stall events before the idle kill, proactive directives, relaunch and telemetry.

- [`95bfc51`](https://github.com/foomakers/pair/commit/95bfc5191b85042df7e73811185a952e4e29118f) Thanks [@rucka](https://github.com/rucka)! - Align stale pull requests during delivery before review and merge.

- [#798](https://github.com/foomakers/pair/pull/798) [`791b821`](https://github.com/foomakers/pair/commit/791b821ad69fde0d59889cc010f0d470fabaa4fe) Thanks [@rucka](https://github.com/rucka)! - Retain workflow telemetry after execution cleanup. Resumes append to the existing instance ledger and restarts create a new ledger. The CLI inventories, imports and verifies historical ledgers, while the analyzer deduplicates retained and legacy instances using their lineage. Workflows can choose a telemetry subdirectory. Free-theme brainstorming uses `telemetry/brainstorming/`.

- [#817](https://github.com/foomakers/pair/pull/817) [`148804a`](https://github.com/foomakers/pair/commit/148804a4c71785efd124acdd4392bbcb5485da83) Thanks [@rucka](https://github.com/rucka)! - Select a reusable named capability provider map from a workflow review step. Dry-run shows the selected file and each resolved review binding before execution. Two shipped example workflows share a map so one binding edit applies to both reviews.

- [#819](https://github.com/foomakers/pair/pull/819) [`c1e0fa4`](https://github.com/foomakers/pair/commit/c1e0fa4eaee1f1503ca57215e411412ca9a51004) Thanks [@rucka](https://github.com/rucka)! - Configure versioned request and result prompts for a named review capability binding. Pair resolves the prompts before launch, validates the completed result against the slot contract, and records the installed skill and prompt revisions in the coupling review.

- [`c835416`](https://github.com/foomakers/pair/commit/c835416048a2b0a240a383f38a086d1e4bf1f442) Thanks [@rucka](https://github.com/rucka)! - Resume interrupted workflow runs automatically by stop reason: retry, credits cool-off or stay stopped, with a per-step budget. Add `--no-resume` to opt out.
  Let the CI fact read wait up to 3 minutes instead of 30 seconds when GitHub is slow.

- [#848](https://github.com/foomakers/pair/pull/848) [`b282258`](https://github.com/foomakers/pair/commit/b282258187a4e28b13d1b9951a5e71f152b7291a) Thanks [@rucka](https://github.com/rucka)! - Declare a step `prompt` as literal text or `{text|file, at}`; files resolve relative to the declaring workflow inside the project. `prompt-at` is removed: use `prompt.at`.

- [#855](https://github.com/foomakers/pair/pull/855) [`2a21ae4`](https://github.com/foomakers/pair/commit/2a21ae42a63674286696ac822f87b202a629952e) Thanks [@rucka](https://github.com/rucka)! - Parameterize reusable workflows: `params` (string, number, boolean) with defaults, `${params.name}` markers expanded before validation, include `with` binding the callee's params, and `pair run --param name=value` / `--params-file`. An include's `with` no longer forwards step options.

- [#863](https://github.com/foomakers/pair/pull/863) [`8032bb7`](https://github.com/foomakers/pair/commit/8032bb7c0a314f4340560a9569a6c94779785703) Thanks [@rucka](https://github.com/rucka)! - Risk classification moves to the shipped `classify-risk` workflow, included with `uses: classify-risk` (`mode: initial` or `reassess`, which never lowers the existing tier). `refine-story` and `review` no longer classify and `with.classify` now fails validation: add the include to keep classifying. A project `classify-risk.yaml` replaces the shipped one.

- [#683](https://github.com/foomakers/pair/pull/683) [`d2fd61e`](https://github.com/foomakers/pair/commit/d2fd61e0fbff9b684cd65bc80d4ed669e7b7ca3f) Thanks [@rucka](https://github.com/rucka)! - Cycle worktrees use a repository-scoped default root. A top-level `pair.config.json.worktreeRoot` or explicit root selects a direct path; foreign Git worktrees stop for manual resolution.

- [`f079908`](https://github.com/foomakers/pair/commit/f07990841f590ae43edcc75e59bfdd0ed26bfa78) Thanks [@rucka](https://github.com/rucka)! - run: `--cards a,b,c` runs an ordered card list serially, each via its own `--card` lifecycle; unfinished retryable cards are retried in passes when board, linked PR, or cycle state advances. A Pair review conclusion counts when its ready-to-merge label and successful check agree, without requiring a native approval. Card completion is read just before dispatch, so a card finished during an earlier run is skipped. Successful preparation stays retryable; completed and terminal cards do not retry. A no-progress pass stops with per-card reasons, and a safety failure halts at once. Pass cap = `--max-iterations`; exit 0 all at target / 1 any failed / 2 usage. CLI help and `reference/cli/commands.mdx` updated.

### Patch Changes

- [#635](https://github.com/foomakers/pair/pull/635) [`e6484f3`](https://github.com/foomakers/pair/commit/e6484f3b4f0db4dd8eb876f6266294e2cec1cafc) Thanks [@rucka](https://github.com/rucka)! - run --root: report clean unattended preparation skips with their reason in live rows, terminal events and batch audit. A card that subsequently completes a delivery cycle remains completed.

- [`2a78de2`](https://github.com/foomakers/pair/commit/2a78de26838610eaf209b1b863b10cd3fd9f7413) Thanks [@rucka](https://github.com/rucka)! - run: omitted loop parallelism inherits adopted global or per-tier limits, otherwise KB default 1, with source attribution in diagnostics and audit; explicit parallel, iteration and repair limits override adoption values; resolve selection from the winning autonomy key or preset for loop and card eligibility, including full-preset red and untagged cards under autonomous consent.

- [`1fd7387`](https://github.com/foomakers/pair/commit/1fd7387f9e2a9ad5e1d3f4397439b14f2f9578ca) Thanks [@rucka](https://github.com/rucka)! - Handle owned engine pipe EPIPE as a controlled failed stage so durable handoffs advance and missing handoffs retry or park. Reap the engine process group before retry, preserve unrelated child errors, and continue root and watch runs after a process-parked card.

- [#637](https://github.com/foomakers/pair/pull/637) [`a045fb9`](https://github.com/foomakers/pair/commit/a045fb9a476f7af08a69d9ea2bc9341ee073a2cc) Thanks [@rucka](https://github.com/rucka)! - run: a candidate whose tier disagrees with its risk labels is blocked with its reason (printed) instead of failing the whole selection; other eligible cards continue. classify: review context projects the final risk tier to the linked card with read-back, unconfirmed propagation reported.

- [#634](https://github.com/foomakers/pair/pull/634) [`f458841`](https://github.com/foomakers/pair/commit/f4588417c51030d11d7c17076a3dcdf78408495e) Thanks [@rucka](https://github.com/rucka)! - run: prepared cards counted as prepared (not failed) in the loop summary; only merge-parked with awaiting-human is reported awaiting-human, halted parks stay failed; latest card result wins.

- [#639](https://github.com/foomakers/pair/pull/639) [`46b48fe`](https://github.com/foomakers/pair/commit/46b48fe89ab2185e27809236ba22de5c4301f354) Thanks [@rucka](https://github.com/rucka)! - run --root / loop / implement: one dependency grammar (canonical field, line-start `Depends on #N`, `Blocked by #N`); dependency-blocked cards are excluded before preparation, unrecognised declarations fail closed with repair guidance.

- [#633](https://github.com/foomakers/pair/pull/633) [`e803703`](https://github.com/foomakers/pair/commit/e80370337d50e3b88bcfa24a94aeb4c2c4e7b79a) Thanks [@rucka](https://github.com/rucka)! - merge: confirmed merge removes premerge pr-state labels with read-back; resume after host merge finishes cleanup without merging again; unconfirmed cleanup reports merged with closure unfinished.

- [#643](https://github.com/foomakers/pair/pull/643) [`15027f5`](https://github.com/foomakers/pair/commit/15027f50ca532df14d701c8d2ba6ae40963b53a8) Thanks [@rucka](https://github.com/rucka)! - run: interrupt (SIGTERM/SIGINT) also kills the engine process group; idle/total timeout now settles in bounded time — SIGTERM, then SIGKILL and pipe release after the 5s engine grace — even when the engine ignores SIGTERM or a descendant holds stdout open, and the engine process group (descendants included) is killed; a terminal success arriving after expiry stays a timeout.

- [#682](https://github.com/foomakers/pair/pull/682) [`23d1fec`](https://github.com/foomakers/pair/commit/23d1fecb93526a10d903c80369df28d0d37add80) Thanks [@rucka](https://github.com/rucka)! - Retry transient host reads, including connection resets and I/O timeouts, up to four attempts within 30 seconds. Reconcile uncertain marker writes and merges by read-back; park exhausted delivery cycles with a resume token instead of discarding stage work.

- [`a6d4417`](https://github.com/foomakers/pair/commit/a6d44173199870fba4fc9c0aed46ccacf43c8b8a) Thanks [@rucka](https://github.com/rucka)! - Root runs prioritize Review, In Progress, then Ready before scheduling; conflicting cards stay queued until their mutex is released. `--state-order` overrides the adopted delivery order for one run and rejects an explicit null value.

- [`3337880`](https://github.com/foomakers/pair/commit/33378806b960855cd2f19e45b07df0c485818b5b) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.

- [`6cf14ae`](https://github.com/foomakers/pair/commit/6cf14aee12c58cf888971a62b5cf95e6993b841e) Thanks [@rucka](https://github.com/rucka)! - run: codex converges like claude — repair attempt numbers derive from the red-spec handoff count (no stale-write), failed-attempt strays are stashed before prepare attempt > 1, seal adds the prettier ignore entry for RED manifests, codex final result is read from `--output-last-message` when the stream's last message is not the result JSON, instruction-style packets state the role `tools:` allowlist, prepare carries the validator's enumerate-first checklist, opt-in `PAIR_CODEX_HOME` isolates codex from user skills/MCP config.

- [`e229408`](https://github.com/foomakers/pair/commit/e229408413e975bd04a4acd6fd531691bd634a07) Thanks [@rucka](https://github.com/rucka)! - Keep story board membership, PR status, DoD, and epic content aligned through the bound PM adapters; add a report-only board audit with explicit repair. Update existing canonical and linked epic child checkboxes in place while preserving surrounding prose. Authorize PR board transitions by same-repository identity, a closing link or branch reference, and the triggering sender's current write permission. Exclude development authorization evidence from CLI installation. Scope board membership and status to the adopted view (GitHub project, Linear project view, Azure area path); converge closure without completion on the native close, writing a board column only when `not-planned-state` is adopted; initialize an empty status; link split PM ids through one `Refs:` line that must resolve to a card; read large backlogs page by page with errors free of card text; enumerate Azure Scrum and adopted story types; record each audit repair as a manual unblock in delivery telemetry. Resolve the GitHub board from `pm-project` (full title or number) or the one project linked to the repository, never from prose; derive PR-event transitions from every linked PR so a superseded unmerged PR never closes a card; read the PR listing once per audit; redact argv values from host errors; follow the adopted Azure Done state. Share one PR→card link grammar between the board workflow and every code host's `linkedPr`; report an unconfigured board as a skip with a notice instead of failing the job; keep board-resolution errors from resetting a card's status. Count only same-repository PRs as card links, and route external ids such as `AB#N` through `Refs:` only. A PR links at most one card: several distinct links are ambiguous and sync nothing. Report an ambiguous PR link as a `pr-link-ambiguous` gap instead of dropping the card.

- [#655](https://github.com/foomakers/pair/pull/655) [`c434aa2`](https://github.com/foomakers/pair/commit/c434aa2f14e963bf5f416cbd1580c6c413a1752e) Thanks [@rucka](https://github.com/rucka)! - `pair run --engine claude` pins `outputStyle: default` so a user output style cannot break stage results. A claude stage with no parseable result now reports the tail of its last message.

  Cycle dispatch drains its complete JSON output before exiting, including typed refusals and CLI errors, so large verification packets remain parseable through the Node 20 process boundary.

- [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7) Thanks [@rucka](https://github.com/rucka)! - The card state set by a workflow step only moves forward (a card in Review stays in Review through `fix`). Base configuration `claude` judges on Sonnet medium; `claude-cheap` and `codex-cheap` build and fix on the lightest model.

- [`716d3a3`](https://github.com/foomakers/pair/commit/716d3a3de24b0d217c76e1b7b682fdbb97ba0138) Thanks [@rucka](https://github.com/rucka)! - Recover validator outcomes, remediation preparation, failed seals and publication diagnostics while preserving sealed evidence. Reject recovered preparation heads that omit the reviewed commit and preserve mismatch diagnostics when recovery refuses.

- [`ef7e933`](https://github.com/foomakers/pair/commit/ef7e933b31fac9c99c26f25705213389df0ba544) - cycle: a custody override survives a reset that archived its block; a `.github/workflows/**` commit above a doc seal is the overridable `manual-infra-commit` (other code stays `doc-code-change`); `resolve` moves superseded-epoch handoffs of the dispatched phase to `reset-<date>-*` and logs them; `pair run` takes a per-card `<runDir>/run.lock` (a second run from another checkout or under an adopted run id exits `run-locked` with pid and host; from the same checkout the card lock still skips it `run-in-progress`; dead same-host pid taken over); a failing remote check of the obligation's gate on the PR head replaces a local `unprovable` refusal with `remote-check-failed` (check, sha, url).

- [#736](https://github.com/foomakers/pair/pull/736) [`a254646`](https://github.com/foomakers/pair/commit/a254646a42262cd6b84e799d08f17a5bafc3c483) Thanks [@rucka](https://github.com/rucka)! - Expand reusable workflows before validation and execution, including preview and frozen resume.

- [#732](https://github.com/foomakers/pair/pull/732) [`0d13908`](https://github.com/foomakers/pair/commit/0d139083d9dcec36cbe37394d59543155e3de06a) Thanks [@rucka](https://github.com/rucka)! - `ci-green` never sleeps past its `timeout-minutes`. The runner passes the skill invocation, inputs, options, execution mode and result contract. A declared gate failure follows the workflow’s failure routing.

  Wire workflow gates, approval and merge to the GitHub adapter. Keep approvals and merges pinned to the verified pull request head.

- [#730](https://github.com/foomakers/pair/pull/730) [`a430910`](https://github.com/foomakers/pair/commit/a4309106ce14bee97da5963abad7053502b97143) Thanks [@rucka](https://github.com/rucka)! - workflow `implement` step: tasks that need a person are skipped and listed; `needs-human` only when an unrecorded decision blocks every remaining task. Custom Gate Registry gains a `Target` column (increment, pr, review, release); `gate:*` scripts; the repo registry leaves out what husky already runs. Workflow steps take `gates:` (registry key, `target:<name>` or `command:<line>`) run by the host after the step; `with.gates` removed from `implement`; skills take `$gates: none`.

- [#734](https://github.com/foomakers/pair/pull/734) [`644c7e1`](https://github.com/foomakers/pair/commit/644c7e1edcb293e75ee5f5bcb579406adcbc8989) Thanks [@rucka](https://github.com/rucka)! - workflow `implement` step: the agent attempts every task, one commit per task, one pull request for the card; a task it cannot finish is parked with its reason instead of failing the run before trying. `failed` only once every task was attempted.

- [`f6c2d1c`](https://github.com/foomakers/pair/commit/f6c2d1cca12b3b0d1e0800cab43661de97ab8e5b) Thanks [@rucka](https://github.com/rucka)! - Test lanes (module/integration/e2e via `PAIR_TEST_LANE`) and a module-lane guard against real subprocesses ([#742](https://github.com/foomakers/pair/issues/742), T-1/T-2). Host PM recovery cases run in the module lane with fake transport; real sh/curl cases moved to an integration lane (T-3).

  Run module cases (partial T-4): main-checkout lookup behind an injected git/disk boundary; engine inventory and gate commands faked in module tests; 13 run test files leave the subprocess allowlist; real stdio exchange kept in `skill-probe.integration.test.ts`.

  Restore real-boundary coverage (T-6): real-I/O tests renamed to `*.integration.test.ts` and run by the integration lane; the temporary exclusion manifest is removed; obsolete per-copy host-recovery tests deleted with their scripts.

  Record CLI test lanes and unit isolation (T-7): ADL 2026-12-01 amending the colocation ADL, way-of-working lane placement.

- [#793](https://github.com/foomakers/pair/pull/793) [`01e9390`](https://github.com/foomakers/pair/commit/01e939048910978ac08a6934b63c3d0da43e6dcb) Thanks [@rucka](https://github.com/rucka)! - Test suite retrospective: test files follow the module naming convention (`pair-test/file-name` rule, `pnpm test-names:check` in the gate), redundant tests removed with witnesses, workflows `index.ts` split into modules, `workflows:test` retired, `regression:replay` reduced to `link` and `claude`.

- [#794](https://github.com/foomakers/pair/pull/794) [`c48707b`](https://github.com/foomakers/pair/commit/c48707b58a3c53176e0a4cf2698f7980a16e6274) Thanks [@rucka](https://github.com/rucka)! - Skill evals (`*.eval.*`) are excluded from packaging via the registry `exclude` glob; oxlint rejects evals/tests outside the skill folder ([#792](https://github.com/foomakers/pair/issues/792)).

- [#857](https://github.com/foomakers/pair/pull/857) [`7e9afe9`](https://github.com/foomakers/pair/commit/7e9afe923a027e3693504575ef8b08a71573a997) Thanks [@rucka](https://github.com/rucka)! - workflows: a `classify` step declares one source (script, prompt or skill) and its outputs, stored under its step id; the host runs scripts with JSON on stdin and stdout; a rejected agent result is retried with its per-field validation detail. The kind writes no label: shipped `refinement` classifies during refinement.

- [#858](https://github.com/foomakers/pair/pull/858) [`f69c7b8`](https://github.com/foomakers/pair/commit/f69c7b8d9af844d63c8f3341e82b8c4bfd36b79c) Thanks [@rucka](https://github.com/rucka)! - workflows: a step `when` combines `all`, `any` and `not` with card filters and typed output predicates (`is`, `gt`, `gte`, `lt`, `lte`, `exists`); a missing output is unknown, and only a true condition runs the step.

- [#859](https://github.com/foomakers/pair/pull/859) [`b844369`](https://github.com/foomakers/pair/commit/b8443691dc6c61102f6b3ea32d16d8c9c73ce409) Thanks [@rucka](https://github.com/rucka)! - workflows: step order is inferred from the outputs a step reads in `inputs` and `when`; dependency cycles fail validation; a new loop round resets the body outputs.

- [#860](https://github.com/foomakers/pair/pull/860) [`0c9dab4`](https://github.com/foomakers/pair/commit/0c9dab40c9e2708604453701e65f4bea1dfe40ca) Thanks [@rucka](https://github.com/rucka)! - workflows: a `when` gate on an include applies to the whole included workflow.

- [#856](https://github.com/foomakers/pair/pull/856) [`3f57c8b`](https://github.com/foomakers/pair/commit/3f57c8ba1e16f2275bc1842318e6cc8a29aa4ce9) Thanks [@rucka](https://github.com/rucka)! - New `labels` workflow step kind: adds, removes or replaces card labels by prefix from literal or bound values. It writes only the difference, so a rerun changes nothing, and it refuses conflicting operations before any write.

- [#861](https://github.com/foomakers/pair/pull/861) [`8c28026`](https://github.com/foomakers/pair/commit/8c280269efc6d2bf3ddb2c06f5f903c89fe8c76f) Thanks [@rucka](https://github.com/rucka)! - workflows: simulate routing with dry-run.

- [#862](https://github.com/foomakers/pair/pull/862) [`0fad8bc`](https://github.com/foomakers/pair/commit/0fad8bcffa52902c20b889a25d8fff52eb70c85f) Thanks [@rucka](https://github.com/rucka)! - workflows: record and explain why each `when` ran or skipped a step or include, in state, telemetry, monitor and report.

- [#852](https://github.com/foomakers/pair/pull/852) [`6bf5718`](https://github.com/foomakers/pair/commit/6bf57186f447b355ea4ca02a710a8d1e74310a51) Thanks [@rucka](https://github.com/rucka)! - Decouple workflow execution and resume from the source grammar: the parser is an edge, `validatePlan` checks any plan, and anchors, aliases and tags are refused as unsupported constructs.

- [#851](https://github.com/foomakers/pair/pull/851) [`542968d`](https://github.com/foomakers/pair/commit/542968d71112a3a94f1de6d5f5cafb0f59eeb07a) Thanks [@rucka](https://github.com/rucka)! - workflow-run: --root selects cards for any workflow; in-session selection via shared @pair/workflows module.

- [`7c0ed20`](https://github.com/foomakers/pair/commit/7c0ed2063de43270c8175c722a55378bdf040e6b) Thanks [@rucka](https://github.com/rucka)! - workflow profiles accept the [#617](https://github.com/foomakers/pair/issues/617) routing stages refine-story, plan-tasks, triage, classify (declared, not yet wired); shipped profiles and KB guide aligned.

- [`c74378e`](https://github.com/foomakers/pair/commit/c74378eacbdb928947a6bf52c84401361b5f34fc) Thanks [@rucka](https://github.com/rucka)! - run --root: at effective parallelism 1 every dependency-allowed card runs serially (mutex applies only to concurrent scheduling); batch audit line adds `excludedReasons=` (percent-encoded JSON, `excluded=` ids unchanged)

- [`dfe38ad`](https://github.com/foomakers/pair/commit/dfe38ad4df49952d6207da6267387b080f66dbdc) Thanks [@rucka](https://github.com/rucka)! - run: `--engine codex` reads the stage final result and `PAIR-ROOT-CANDIDATES` from codex's last agent message (stages advance, root selection no longer 0); failure detail carries the message tail; `xhigh`/`max` effort passed through to codex; codex stdin notice no longer relayed

- [#620](https://github.com/foomakers/pair/pull/620) [`29baf58`](https://github.com/foomakers/pair/commit/29baf5859be54f808c996eea8daee95105e5c8b1) Thanks [@rucka](https://github.com/rucka)! - Test audit and gates (US-613): `pnpm --filter @pair/dev-tools test-audit` regenerates `test-audit/` (baseline from 3 seeded runs, U1–U8 classification with `not measured` for unsupported signals, reconciled per-module/level report, removal plan); gates G1–G8 with one config (`docs/testing/test-policy.config.json`), staged rollout (report-only default) and bypass labels. KB: behavior-first test guideline, Testing rules in AGENTS.md, Test plan section in the user-story template. Seven no-assertion tests gained explicit assertions; three order-dependent tests quarantined.

- [`3bf355b`](https://github.com/foomakers/pair/commit/3bf355b1f8132eb9b616de6abda1d0a8e257358c) Thanks [@rucka](https://github.com/rucka)! - Use native TypeScript 7 for workspace checks and builds. Preserve declaration consumers and the manual CLI artifact, and catch unresolved side-effect imports.

- [`70f030d`](https://github.com/foomakers/pair/commit/70f030d894274cd39bab6e9afd33d3406bde73e5) Thanks [@rucka](https://github.com/rucka)! - Improve delivery recovery for blocked cards and exhausted review loops. Show the current status inline and keep detailed process diagnostics in verbose output.

- Updated dependencies [[`9406680`](https://github.com/foomakers/pair/commit/94066804a0bcacc42059f85de560ce520be037da), [`90d0651`](https://github.com/foomakers/pair/commit/90d0651b9aa88d80b14756f76264c1f72231374d), [`a59fcf4`](https://github.com/foomakers/pair/commit/a59fcf43294049974b305176c0fd43c71cd3399f), [`a045fb9`](https://github.com/foomakers/pair/commit/a045fb9a476f7af08a69d9ea2bc9341ee073a2cc), [`46b48fe`](https://github.com/foomakers/pair/commit/46b48fe89ab2185e27809236ba22de5c4301f354), [`23d1fec`](https://github.com/foomakers/pair/commit/23d1fecb93526a10d903c80369df28d0d37add80), [`8619095`](https://github.com/foomakers/pair/commit/86190950e8446665631a370f431a1a52bb4b72d4), [`7c0ed20`](https://github.com/foomakers/pair/commit/7c0ed2063de43270c8175c722a55378bdf040e6b), [`3337880`](https://github.com/foomakers/pair/commit/33378806b960855cd2f19e45b07df0c485818b5b), [`6cf14ae`](https://github.com/foomakers/pair/commit/6cf14aee12c58cf888971a62b5cf95e6993b841e), [`7649df3`](https://github.com/foomakers/pair/commit/7649df354f72fb0600346a9d721a34d18c28c164), [`b979240`](https://github.com/foomakers/pair/commit/b97924068374f15ab80c1e726f170829c61ee9e5), [`fe576f1`](https://github.com/foomakers/pair/commit/fe576f1f9e383ed2dbf56affb2ffbfc91ad5ebd4), [`e556077`](https://github.com/foomakers/pair/commit/e556077d93e93615fa50e47b6944362169beb364), [`e229408`](https://github.com/foomakers/pair/commit/e229408413e975bd04a4acd6fd531691bd634a07), [`fba7b66`](https://github.com/foomakers/pair/commit/fba7b66a45d647db1cccfbd07c4d7564eae03901), [`dc26c52`](https://github.com/foomakers/pair/commit/dc26c52cfdcfca16d6baebfd0e5def9c843ce1ac), [`92ed98e`](https://github.com/foomakers/pair/commit/92ed98eb96b92dd00f19e5a65afbdfe75eaf01c5), [`65e3850`](https://github.com/foomakers/pair/commit/65e3850d23fe31320b914b19b4098fd343612006), [`24b801b`](https://github.com/foomakers/pair/commit/24b801b138b84ad4288e94e5608fcb3976f0b575), [`8c2cca0`](https://github.com/foomakers/pair/commit/8c2cca06a40739b00005d7da3768a5255208b77e), [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7), [`35f683b`](https://github.com/foomakers/pair/commit/35f683b4e69594facb9851b9392383c25809cff7), [`c976d47`](https://github.com/foomakers/pair/commit/c976d473a669417fe72a4c61fcf75af497a0e15e), [`fd51a6e`](https://github.com/foomakers/pair/commit/fd51a6e0a8c3f2ebb8795668c9cd7ad83d49ed13), [`077a99e`](https://github.com/foomakers/pair/commit/077a99ef98173c6d06b8079a7cbc08a19a75957f), [`0b7b289`](https://github.com/foomakers/pair/commit/0b7b28919ae073b96477126e610af60d2122defa), [`716d3a3`](https://github.com/foomakers/pair/commit/716d3a3de24b0d217c76e1b7b682fdbb97ba0138), [`ef7e933`](https://github.com/foomakers/pair/commit/ef7e933b31fac9c99c26f25705213389df0ba544), [`031caa1`](https://github.com/foomakers/pair/commit/031caa1901ceaba7dffcac2e478c6ec2c8b859c3), [`ca7295a`](https://github.com/foomakers/pair/commit/ca7295a11c6f8ccdce9f5982cc1582496f648200), [`26a150b`](https://github.com/foomakers/pair/commit/26a150bd42bcb39e912bc9f9ee61536245a92402), [`4b19287`](https://github.com/foomakers/pair/commit/4b1928769ecdbbc4d060b0d030d0edd106f5d645), [`a254646`](https://github.com/foomakers/pair/commit/a254646a42262cd6b84e799d08f17a5bafc3c483), [`cffeb6c`](https://github.com/foomakers/pair/commit/cffeb6c8b5b21bfa3b92ef344a36338e3d15cd16), [`817c5dd`](https://github.com/foomakers/pair/commit/817c5dd1a6f561cb42502894a4b8daadb3fcce38), [`90d4e64`](https://github.com/foomakers/pair/commit/90d4e64e0f09ed793ce722bf54402f5d0288e3fe), [`0f2edfb`](https://github.com/foomakers/pair/commit/0f2edfb828bf0f246a99907ae2921193a212f55d), [`e9fd9b5`](https://github.com/foomakers/pair/commit/e9fd9b51c3e2444d90081b9da5ab26ab118dc0d4), [`f9e2703`](https://github.com/foomakers/pair/commit/f9e2703fee466ea5fdab439629e8db0fc66d081a), [`fb0887e`](https://github.com/foomakers/pair/commit/fb0887e016cb03b73bdaa55f3bd9c5a79c010160), [`0253cbb`](https://github.com/foomakers/pair/commit/0253cbbd409f4aafd5ef272e1b31cd1a7bc97bb0), [`6b31a66`](https://github.com/foomakers/pair/commit/6b31a664fb3bb27849bc098b55519e35b6f42eb4), [`52422cb`](https://github.com/foomakers/pair/commit/52422cbde5162fa36eb861e654bb6b0b68dd1f0d), [`4392f9f`](https://github.com/foomakers/pair/commit/4392f9fe4ed4e62cdea3066b0f55b388a5cc0e7f), [`f2aa5e9`](https://github.com/foomakers/pair/commit/f2aa5e94b518f201fee411a453f50db61166de5c), [`3dc2c3c`](https://github.com/foomakers/pair/commit/3dc2c3c4258b8514d75bee9547511dbd6e71c835), [`e1f0244`](https://github.com/foomakers/pair/commit/e1f0244fded2c6af4b2a702975b442057a3bd094), [`59ad70a`](https://github.com/foomakers/pair/commit/59ad70ad056525e11295d2d6aaca3844193a8897), [`b030bc4`](https://github.com/foomakers/pair/commit/b030bc4bef88a2f8f6799e377e52e78318c356d3), [`48a3877`](https://github.com/foomakers/pair/commit/48a3877253b811d1b708322c8df60a309d1a2816), [`c48707b`](https://github.com/foomakers/pair/commit/c48707b58a3c53176e0a4cf2698f7980a16e6274), [`791b821`](https://github.com/foomakers/pair/commit/791b821ad69fde0d59889cc010f0d470fabaa4fe), [`5da73b3`](https://github.com/foomakers/pair/commit/5da73b3a4351fd11adfa98c238940e6f1cf285e4), [`fc5fce5`](https://github.com/foomakers/pair/commit/fc5fce5453819c7f488bcd9f5fda20e84dcbea03), [`8910e4d`](https://github.com/foomakers/pair/commit/8910e4d0b75f4cac593f3f8b1ac62beaf2fd8eb7), [`94b3a29`](https://github.com/foomakers/pair/commit/94b3a296f20468e2b010021548ebba5999f175e9), [`6fe7ae0`](https://github.com/foomakers/pair/commit/6fe7ae032346a16d451072e35e1894ffe1a54117), [`d09f051`](https://github.com/foomakers/pair/commit/d09f051b05b706a0a28386e4fef1e1c31cf93fbf), [`148804a`](https://github.com/foomakers/pair/commit/148804a4c71785efd124acdd4392bbcb5485da83), [`c1e0fa4`](https://github.com/foomakers/pair/commit/c1e0fa4eaee1f1503ca57215e411412ca9a51004), [`c835416`](https://github.com/foomakers/pair/commit/c835416048a2b0a240a383f38a086d1e4bf1f442), [`7e9afe9`](https://github.com/foomakers/pair/commit/7e9afe923a027e3693504575ef8b08a71573a997), [`b282258`](https://github.com/foomakers/pair/commit/b282258187a4e28b13d1b9951a5e71f152b7291a), [`2af6bf8`](https://github.com/foomakers/pair/commit/2af6bf878833c1ba7490c68e5941cee34caf6c41), [`f69c7b8`](https://github.com/foomakers/pair/commit/f69c7b8d9af844d63c8f3341e82b8c4bfd36b79c), [`b844369`](https://github.com/foomakers/pair/commit/b8443691dc6c61102f6b3ea32d16d8c9c73ce409), [`2a21ae4`](https://github.com/foomakers/pair/commit/2a21ae42a63674286696ac822f87b202a629952e), [`0c9dab4`](https://github.com/foomakers/pair/commit/0c9dab40c9e2708604453701e65f4bea1dfe40ca), [`8c28026`](https://github.com/foomakers/pair/commit/8c280269efc6d2bf3ddb2c06f5f903c89fe8c76f), [`0fad8bc`](https://github.com/foomakers/pair/commit/0fad8bcffa52902c20b889a25d8fff52eb70c85f), [`191d273`](https://github.com/foomakers/pair/commit/191d2737f2325960395e691028e1ebacb1995125), [`6bf5718`](https://github.com/foomakers/pair/commit/6bf57186f447b355ea4ca02a710a8d1e74310a51), [`542968d`](https://github.com/foomakers/pair/commit/542968d71112a3a94f1de6d5f5cafb0f59eeb07a), [`e483580`](https://github.com/foomakers/pair/commit/e4835809dbe3f5fe4339dfe377f3435133af8a81), [`86e5e49`](https://github.com/foomakers/pair/commit/86e5e496fd5f5c473f0117cd4eb5617c0e4cb6bb), [`ac7d015`](https://github.com/foomakers/pair/commit/ac7d0156f0013020af7a0eaea1743082ebc42db0), [`3c0e489`](https://github.com/foomakers/pair/commit/3c0e489e3253d2e5ebafd23375671451803e4ad3), [`d2fd61e`](https://github.com/foomakers/pair/commit/d2fd61e0fbff9b684cd65bc80d4ed669e7b7ca3f), [`cd2b380`](https://github.com/foomakers/pair/commit/cd2b3802bf37a84c7c5c081e451380004108bbe7), [`70f030d`](https://github.com/foomakers/pair/commit/70f030d894274cd39bab6e9afd33d3406bde73e5)]:
  - @pair/knowledge-hub@0.6.0-pre.5
  - @pair/content-ops@0.6.0-pre.5
  - @pair/workflows@0.6.0-pre.5

## 0.5.2

### Minor Changes

- [`b167de2`](https://github.com/foomakers/pair/commit/b167de27a9c33a9b0bfd9c026c619ba6b855c56b) Thanks [@rucka](https://github.com/rucka)! - `pair-cli run` shows live per-card progress: on a terminal each card keeps one line rewritten in place (id, title, stage `prepare` → `implement` → `review` → `fix N/max` → `merge`, PR, elapsed, then `✔ merged` / `⏸ awaiting-human` / `⚠ escalated` / `✖ failed` / `? unknown` when the engine returned no readable card status), with one row per card under `--parallel`. A finished card's line is printed once above the live rows, which show only running cards and never grow past the terminal height. Without a terminal you get one timestamped line per event. `--json` prints the events as NDJSON, `--quiet` gives back the old output, `--no-color` and `NO_COLOR` turn colors off.

  The audit file is written live: a `loop-start` line before the first selection, then one JSON line per event, so you can `tail -f` it and a killed run keeps its trail. The banner prints the absolute audit path; the end summary lists cards merged / parked / failed / unknown and how many eligible cards are left.

  The run outcome is now truthful: a workflow HALT, a background workflow cut before it finished, or an idle timeout exits non-zero instead of reporting `success`. A run is stopped only after 30 minutes with no engine event (`--idle-timeout`, `## Stop Predicate` `idle-timeout:`, `pair.config.json` `engine.idleTimeout`); `--iteration-timeout` becomes an opt-in total cap with no default. Both timeouts accept at most 2147483 seconds. `claude` runs with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.

  With the `claude` engine, live stages come from the stage agents of Claude Code's `task_progress` events: a background workflow's log lines never reach `claude -p` output.

  Also in this release:
  - One live row per card for the whole run, `--card` included: the preparation flows into the cycle on the same row, a finished card keeps it and a re-driven card reuses it; the row shows the current step in plain words (`writing tests · try 2`, `coding · <task>`, `reviewing · round 2`, `waiting for CI`) and the PR number once known.
  - A quiet terminal: the driver's technical lines, child output and the loop banner move to the audit and the new `--verbose` flag; a card's notes become its row's detail, never a new line.
  - The loop shows one status row: `Checking for cards (…)…` while it selects, `Waiting for new cards — next check in 10m` while idle.
  - The loop drives each card's cycle in its own process (no nested `pair-cli run`); a card never draws a second live block, its stderr is relayed like stdout, and rows are drawn with auto-wrap off so a wide row is clipped, never duplicated.

- [`9502db6`](https://github.com/foomakers/pair/commit/9502db600aec74adf02fe15fe7b557d0503f08aa) Thanks [@rucka](https://github.com/rucka)! - `pair run` recovers instead of parking or exiting ([#575](https://github.com/foomakers/pair/issues/575)): a merge-time tier gate that comes back red is re-run once on the same reviewed head after `worktree-setup-command`, then routed to the fix stage with the failing gates as findings (or parked `needs-human` once `maxFixRounds` is spent); a durable failure recorded on a PR or base head that has since moved is stale and retried; a review on a head that is no longer the PR head is re-verified; a branch that conflicts with its base is synced mechanically (`Pair-Base-Sync` trailer, checked by custody; a generated mirror takes the side its dataset source took); a failed CI run is re-run once; prerequisites are read deterministically through the PM adapter (`blocked by #<id> (<reason>)`, fail closed; only an issue closed as completed counts as merged). Budgets `autoRecoveryRounds` (default 5) and `maxFixRounds` (default 10, was 3) are `## Autonomy` keys; a spent budget parks the card `needs-human: <reason>` and the run continues; a new run lists earlier exclusions and re-evaluates them.

  Also in this release:
  - CI still red after its re-run goes to the fix stage with the failing checks and their log tail as findings.
  - A preparation refused for a dirty story worktree stashes the stray files (`pair-recovery: …`, kept) and retries; a validation stopped with `seal-not-pushed` is dispatched again; the seal push is no longer killed by a pre-push hook printing over 1 MB.
  - `autoRecoveryRounds` counts only the rounds since the last step that advanced; a durable failure (`failed-preparation`, `failed-contract`…) is driven again once the base or the PR head moved.
  - A GREEN that a gate rejects on a path outside its fixScope reports `contractGaps`; `resolve` routes a revision of the group's contract that may widen the scope by exactly those paths.
  - `implement-phase` resumes the story's own uncommitted work left by an interrupted attempt instead of stopping on it.
  - Generated mirrors are never a contract gap: custody judges a mirror byte-identical to its dataset file by its origin, and `pnpm mirrors:regenerate` also copies the workflow suites into `.claude/workflows/`.

- [`b85513c`](https://github.com/foomakers/pair/commit/b85513c30cec03f5c8a38e67aac77d17bb550222) Thanks [@rucka](https://github.com/rucka)! - Autonomy presets (`preset: full | escalate-red | supervised | custom`, `pair run --preset`), gate values renamed `hold-always | hold-never | hold-when` (bare forms deprecated aliases), `filter: *` for the whole backlog, `merge: hold-never` waives the red explicit approval, no `max-iterations` ⇒ the loop runs to a natural stop, `## Working Cleanup` sweep at `pair run` start, `.pair/working/` added to `.gitignore` on install/update, automation template + bootstrap preset step + `/pair-assistant` legacy migration.

  A `--preset` argument beats every adoption key (legacy `## Eligibility` / `## Auto-Advance` included); only an explicit argument key beats it. With no `--preset`, the adoption applies as declared.

  Also in this release:
  - `--parallel` is optional on the loop: `--watch`, `--preset`, `--until`, `--prepare`, `--merge` and `--predicate` with `--root`/`--filter` run one card at a time.
  - `--watch` stays on: an idle poll never spends the iteration cap (only an iteration that ran a card counts), so a loop waiting for new cards or for a human runs until Ctrl-C or the Stop Predicate.

### Patch Changes

- [`ea2ac5a`](https://github.com/foomakers/pair/commit/ea2ac5a098c721cb027af0a11dc5455b545600bf) Thanks [@rucka](https://github.com/rucka)! - [[#572](https://github.com/foomakers/pair/issues/572)] Unattended loop works with any adopted PM tool: `filesystem` PM adapter (state = folder + Status line, labels line, marker comments, worktree-committed writes, merge-time epic cascade); opaque card ids validated by the bound adapter's `parseCardRef`; card reads (`cycle-state.mjs card`, `whoami`) replace `gh issue` in batch prompts, pair-next and pair-cli.

- [#569](https://github.com/foomakers/pair/pull/569) [`8b3a54e`](https://github.com/foomakers/pair/commit/8b3a54e01c22883072340c500d97b3926d8c54ba) Thanks [@rucka](https://github.com/rucka)! - Release flakes and v0.5 validation defects: `tokens.pipe` test no longer spawns the CLI in a hook, website `ts:check` runs after the build that regenerates `.source`, `run --dry-run --profile <unknown>` halts for `--card` and `--root`, 404 message keeps hyphenated prerelease ids, invalid project config prints the error prefix once, `pair-cli --help | head` exits quietly on EPIPE, docs sidebar separator renders, `package` skips the markdown parse for link-free files, `/pair-assistant` states how to opt back in after a skipped registry and names every installed path.

  Release with `--version X.Y.Z`: CHANGELOG headings and `@pair/*` dependency lines now carry X.Y.Z, like every `package.json` (`changelog-version` step in `version.yml`).

  `install --source <github.com URL>` that is not the official release no longer announces the CLI version in the download line.

- [`b167de2`](https://github.com/foomakers/pair/commit/b167de27a9c33a9b0bfd9c026c619ba6b855c56b) Thanks [@rucka](https://github.com/rucka)! - `pair-cli run` reads the card's AC hash at every resolve: a card edited mid-run no longer loops verify → redirect and stops `failed-verify`.

- Updated dependencies [[`ea2ac5a`](https://github.com/foomakers/pair/commit/ea2ac5a098c721cb027af0a11dc5455b545600bf), [`e1707f9`](https://github.com/foomakers/pair/commit/e1707f937dc48eb140e08a083224a24d85551798), [`6d53c19`](https://github.com/foomakers/pair/commit/6d53c192b26d9544acd94e1263dd9cae6bef63df), [`b167de2`](https://github.com/foomakers/pair/commit/b167de27a9c33a9b0bfd9c026c619ba6b855c56b), [`9502db6`](https://github.com/foomakers/pair/commit/9502db600aec74adf02fe15fe7b557d0503f08aa), [`b85513c`](https://github.com/foomakers/pair/commit/b85513c30cec03f5c8a38e67aac77d17bb550222), [`e64ab51`](https://github.com/foomakers/pair/commit/e64ab51bcf5fc90fb6c2729918edeb7659d93116)]:
  - @pair/knowledge-hub@0.5.2
  - @pair/content-ops@0.5.2

## 0.5.1

### Minor Changes

- [`8166a02`](https://github.com/foomakers/pair/commit/8166a021f738a7b6dbae600b0199dadd3f009fb4) - Agent harnesses: pair runs on pi, opencode, Claude Code and Codex:
  - New `/pair-capability-setup-harness` makes any supported harness a valid pair environment. It resolves the harness, checks it against the project's needs and sets up skill paths, project context and model provider. It never touches credentials and only confirms on re-run. Bootstrap offers it at the end ([#450](https://github.com/foomakers/pair/issues/450)).
  - KB agent-harness guides for pi, opencode, Claude Code and Codex, one fixed 9-section index each, written from real installs ([#450](https://github.com/foomakers/pair/issues/450), [#441](https://github.com/foomakers/pair/issues/441)).
  - `tech/automation.md` gains `## Harness` (supported harnesses, optional `Requires: <access-path>`) and `## Model Policy` (model class per risk tier) ([#450](https://github.com/foomakers/pair/issues/450)).
  - `/pair-workflow-cycle` runs in-session on each harness. Claude Code uses subagents, Codex uses `spawn_agent` ([#441](https://github.com/foomakers/pair/issues/441)), and pi uses a pinned `pi-subagents` bridge (`pi ≥ 0.86.1`, `pi-subagents@0.71.0`). Setup-harness installs these only after an explicit yes. A pi stage resumes only inside its own session, otherwise it starts fresh and says so ([#503](https://github.com/foomakers/pair/issues/503)).
  - A harness with no subagent primitive HALTs with `realization-unavailable` and points to `pair-cli run` ([#486](https://github.com/foomakers/pair/issues/486)).
  - Pair is verified and documented on Claude Code Web ([#225](https://github.com/foomakers/pair/issues/225)).

- [`87b2d5b`](https://github.com/foomakers/pair/commit/87b2d5bb7adf043a8330c6b6b7e107a5aadd09e2) - `/pair-assistant` is now also pair's configuration guide ([#552](https://github.com/foomakers/pair/issues/552)):
  - Capability menu, `kb-cache` and `tokens` rows, and a Configure step that routes each configuration area (autonomy, cycle hooks, blocking severities, workflow profiles, `skipRegistries`, adoption files) to its owner, shows the diff, validates with the installed cycle scripts and writes through record-decision.
  - Docs: new pages `reference/pair-assistant`, `reference/adoption-settings`, `concepts/delivery-workflow`, `developer-journey/lifecycle-modes`; optional marketplace quickstart; "With the CLI / With `/pair-assistant`" pairs; five new diagrams; `docs:staleness` now checks the "Via" line per command and every internal `#anchor`.

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Supervised automation, autonomy and the PR state flow:
  - `/pair-loop` advances the backlog unattended inside a project policy (`tech/automation.md`: `## Eligibility`, `## Stop Predicate`, `## Max Parallelism`, `## Audit Location`), and every setting fails closed. Auto-development eligibility is an adoption tag set by classification ([#250](https://github.com/foomakers/pair/issues/250), [#216](https://github.com/foomakers/pair/issues/216), [#443](https://github.com/foomakers/pair/issues/443), [#458](https://github.com/foomakers/pair/issues/458)).
  - Autonomy model, with one syntax for adoption (`## Autonomy`), `pair-cli run` flags and skill arguments. Selection: `filter` (labels, any-of), `assignee`, `status`, optional `root`. Target: `until: ready | pr | merged`. Two gates, `prepare` and `merge`, written `always | never | when; has: <labels>; lacks: <labels>`. Escalation is checked at every stage boundary and parks the card as `escalated`. Precedence is argument > adoption > KB default, and every effective value is printed with its source. Defaults are unchanged: nothing is prepared or merged without a declared gate. Legacy `## Auto-Advance`/`## Eligibility` still work and are translated ([#521](https://github.com/foomakers/pair/issues/521), [#525](https://github.com/foomakers/pair/issues/525)).
  - Autonomous prepare: refinement and task breakdown run as one phase under the prepare gate. `until: ready` stops after it. An open question escalates the card with `needs-review` and leaves it in Draft ([#523](https://github.com/foomakers/pair/issues/523), [#529](https://github.com/foomakers/pair/issues/529)).
  - Batch = cycle on N cards. `pair-implement-batch` follows the same rules and arguments as `/pair-workflow-cycle` and merges a card only when the merge gate allows it. Without the Workflow tool it falls back to the cycle, one card at a time. `pair-loop` only selects and has no merge of its own. The cycle, the batch (sequential or parallel) and `pair-cli run` are parity-tested ([#524](https://github.com/foomakers/pair/issues/524), [#527](https://github.com/foomakers/pair/issues/527)).
  - The batch engine `pair-implement-batch` and its sibling `pair-refine-batch` (classify, refine or triage) ship as product artifacts with a configurable pipeline, bounded fan-out and a frozen contract ([#219](https://github.com/foomakers/pair/issues/219), [#432](https://github.com/foomakers/pair/issues/432)). Fix: a batch launched with invalid args now fails loudly instead of reporting an empty success ([#401](https://github.com/foomakers/pair/issues/401)).
  - PR state flow separates mechanical gates from judgment review. `pair-review` and `pair-explicit-approval` are required checks, so a PR merges only when gates are green, the review approves and, at 🔴, a human approves ([#234](https://github.com/foomakers/pair/issues/234), [#390](https://github.com/foomakers/pair/issues/390)).
  - Solo-maintainer `/approve <head-sha>` token for 🔴 PRs. Auto-merge re-verifies its signals first. Below 🔴 the explicit-approval check passes on its own, and the merge gate reads the PR's risk tier ([#398](https://github.com/foomakers/pair/issues/398), [#472](https://github.com/foomakers/pair/issues/472), [#495](https://github.com/foomakers/pair/issues/495), [#530](https://github.com/foomakers/pair/issues/530)).
  - Dedicated review identity (GitHub App or bot) plus optional auto-approval for light PRs, gated by adoption ([#218](https://github.com/foomakers/pair/issues/218), [#466](https://github.com/foomakers/pair/issues/466)).
  - `$approval: interactive | auto` lets `assess-*`/`map-*` run non-interactively when composed by a loop ([#410](https://github.com/foomakers/pair/issues/410), [#462](https://github.com/foomakers/pair/issues/462)).
  - `/implement` ticks the inline task checklist and posts one batched progress comment per run ([#220](https://github.com/foomakers/pair/issues/220), [#468](https://github.com/foomakers/pair/issues/468)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Risk classification, quality gates and review:
  - Quality model: three layers, three pillars (cost, security, delivery), classification rules and a tag taxonomy ([#268](https://github.com/foomakers/pair/issues/268)). `/pair-capability-classify` builds the risk matrix in refinement and confirms or raises it in review, then projects `risk:*` tags ([#348](https://github.com/foomakers/pair/issues/348)).
  - Tier-aware pre-merge pipeline: it reads only the `risk:*` tag and treats an untagged item as 🔴 ([#362](https://github.com/foomakers/pair/issues/362)). `verify-quality` runs locally the same check set CI runs for the tier ([#378](https://github.com/foomakers/pair/issues/378)). `/review` names the PR to read the tier from ([#420](https://github.com/foomakers/pair/issues/420)).
  - Opt-in coverage baseline and guardrail ([#368](https://github.com/foomakers/pair/issues/368)). The ratchet commits a raised baseline back as a bot PR ([#405](https://github.com/foomakers/pair/issues/405)) and ships to adopters as `coverage-ratchet.cjs`, emitted by `setup-gates` ([#463](https://github.com/foomakers/pair/issues/463)). Fix: `coverage-gate.sh` is executable ([#424](https://github.com/foomakers/pair/issues/424)).
  - New capabilities: `assess-security` with a deterministic gitleaks secret-scanning layer ([#341](https://github.com/foomakers/pair/issues/341)). `assess-cost` classifies cost in review and has a report mode with billing telemetry ([#361](https://github.com/foomakers/pair/issues/361), [#388](https://github.com/foomakers/pair/issues/388), [#532](https://github.com/foomakers/pair/issues/532)). `assess-coupling` checks the coupling-balance model ([#381](https://github.com/foomakers/pair/issues/381)). `analyze-delivery-metrics` covers AI and retro metrics ([#461](https://github.com/foomakers/pair/issues/461)).
  - Verdict-first code-review template with security, cost and architecture sections, and the open-findings count shown at the top ([#228](https://github.com/foomakers/pair/issues/228), [#376](https://github.com/foomakers/pair/issues/376)). A red-test-before-fix check for bug fixes ([#283](https://github.com/foomakers/pair/issues/283), [#460](https://github.com/foomakers/pair/issues/460)).
  - **Breaking:** the `TECH-DEBT` verdict is retired, and Minor findings block merge like Major. Severity is capped by how a finding is reached, so a contrived scenario is a Question ([#225](https://github.com/foomakers/pair/issues/225), [#442](https://github.com/foomakers/pair/issues/442)).
  - The review writes the PR's `risk:*`/`cost:*` labels from its own classification when it concludes. `publish-pr` no longer copies tags from the story ([#441](https://github.com/foomakers/pair/issues/441), [#516](https://github.com/foomakers/pair/issues/516)).
  - Bootstrap Phase 3.6 drafts the Criticality Table and Overrides ([#422](https://github.com/foomakers/pair/issues/422)). New opt-in `business-impact.trivial-diff` override ([#470](https://github.com/foomakers/pair/issues/470)).
  - **Breaking:** `assess-*` skills are output-only, and `record-decision` is the only generic adoption writer ([#310](https://github.com/foomakers/pair/issues/310)). Report skills are renamed to `analyze-*` (`analyze-debt`, `analyze-code-quality`) ([#327](https://github.com/foomakers/pair/issues/327)).
  - Shared lint/format config guideline, with `setup-gates` provisioning configs and husky hooks ([#273](https://github.com/foomakers/pair/issues/273)). Design rules added to the code-design guidelines ([#274](https://github.com/foomakers/pair/issues/274)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - New `pair-cli` commands and naming:
  - `pair-cli scaffold-kb`: scaffolds an external KB repository with a release script, built on `pair-cli package` ([#391](https://github.com/foomakers/pair/issues/391)).
  - `pair-cli tokens [--baseline]`: measures the token footprint of the installed context and reports the delta against a committed baseline ([#539](https://github.com/foomakers/pair/issues/539)).
  - Every doc, help text and shipped script now names the published binary `pair-cli`. The release smoke scripts fail hard when they cannot find it, instead of skipping ([#473](https://github.com/foomakers/pair/issues/473)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Delivery cycle: one state machine, many realizations:
  - One cycle (prepare → validate → implement → green → verify → merge) with its rules in one owner (`cycle-state.mjs`), and three realizations: in-session `/pair-workflow-cycle`, console `pair-cli run --card`, parallel `pair-implement-batch` on Claude Code. Stages talk through handoffs on disk, never the transcript, and every run resumes from its first incomplete step ([#479](https://github.com/foomakers/pair/issues/479), [#480](https://github.com/foomakers/pair/issues/480), [#486](https://github.com/foomakers/pair/issues/486), [#487](https://github.com/foomakers/pair/issues/487)).
  - New `/pair-workflow-cycle` drives one card one stage per subagent from Claude Code, Codex or pi. It can also enter on an existing PR for fix and review only (`$pr`, `$rounds`) ([#486](https://github.com/foomakers/pair/issues/486), [#494](https://github.com/foomakers/pair/issues/494)).
  - The delivery workflow is rebuilt as a coordinator plus phase skills (`red-spec`, `red-verify`, `green-fix`, `implement-phase`, `review-phase`), with deterministic seal and custody scripts. Five typed subagents ship and install to `.claude/agents/` (`pair-implementer`, `pair-reviewer`, `pair-fix-test-author`, `pair-red-contract-verifier`, `pair-contract-generator`) ([#479](https://github.com/foomakers/pair/issues/479), [#480](https://github.com/foomakers/pair/issues/480), [#432](https://github.com/foomakers/pair/issues/432)).
  - **Breaking (cycle contract):** a fresh card starts at test-first implement with no up-front contract, and its self-review is never recorded. Every open review finding must carry a reproducer or a failure scenario. Findings still go through the sealed prepare → validate → green path. `red-snapshot.mjs seal` requires `--static-gates` ([#506](https://github.com/foomakers/pair/issues/506), [#509](https://github.com/foomakers/pair/issues/509)).
  - `merge` is a cycle stage. It re-reads tier, remote head, `pair-review` and `pair-explicit-approval` live and requires the reviewed head. Only then does it squash-merge, tick the DoD, close the card with its parent cascade, move the board to Done and delete the branch. Any red leaves a comment on the card naming the condition ([#490](https://github.com/foomakers/pair/issues/490), [#520](https://github.com/foomakers/pair/issues/520)).
  - PM and code-host adapters, GitHub and Azure DevOps. Card operations follow `pm-tool` and PR operations follow `code-host`. The cycle scripts no longer call `gh` directly. A declared host with no adapter HALTs with `host-unsupported`, with no silent GitHub fallback. A KB extension guide shows how to add an adapter (8 methods, worked stub) ([#492](https://github.com/foomakers/pair/issues/492), [#513](https://github.com/foomakers/pair/issues/513)).
  - Cycle Hooks in `## Cycle Hooks`: `pre-/post-<stage>`, `pre-/post-cycle` and `on-halt`. A failing `pre-*` HALTs (`failed-hook`), `post-*` only logs, and stage hooks run in the story worktree. One executor serves both coordinators ([#489](https://github.com/foomakers/pair/issues/489), [#519](https://github.com/foomakers/pair/issues/519)).
  - Workflow profiles: named JSON profiles set engine, model (id, `cheap|balanced|frontier` or `by-tier`), effort and context per stage, via `pair.config.json` `workflowProfiles`, `--profile` or `--workflow-config`. They fail closed on typos and unknown stages ([#488](https://github.com/foomakers/pair/issues/488), [#517](https://github.com/foomakers/pair/issues/517)).
  - Adoption decides what blocks: `## Blocking Severities` (default `Critical, Major, Minor`). The hard-coded 40-dispatch cap is gone, replaced by an optional `max-dispatches: <n> [warn|block]`. `supersede` recovers any stage's last handoff ([#514](https://github.com/foomakers/pair/issues/514), [#515](https://github.com/foomakers/pair/issues/515)).
  - The four cycle agents default to `sonnet` ([#498](https://github.com/foomakers/pair/issues/498)). A custody check can be waived only by an explicit, attributed override ([#497](https://github.com/foomakers/pair/issues/497)). Machine contracts are derived from KB templates and cached by hash ([#292](https://github.com/foomakers/pair/issues/292), [#318](https://github.com/foomakers/pair/issues/318)).
  - KB `collaboration/automation/delivery-cycle.md`: one reference for the cycle, stages, realizations, profiles, hooks, merge and adapters, with diagrams ([#493](https://github.com/foomakers/pair/issues/493), [#530](https://github.com/foomakers/pair/issues/530)).
  - Fixes: every remediation group gets its own findings. red-spec refuses unformatted test artifacts. red-verify lists every gap in one rejection. implement-phase moves the card to `In Progress` and lists external AC as pending live verification. An external-only block can always be answered with `decide`. A bare `eslint` inside a package finds the shared config ([#542](https://github.com/foomakers/pair/issues/542)).
  - Fixes: every stage resolves with `--acHash`. A decided external blocker gets re-reviewed. The worktree checks out an existing card branch. Post-merge closure resolves the repo slug and deletes the branch through the host API. Review noise is reduced across escalations and resumes ([#373](https://github.com/foomakers/pair/issues/373), [#374](https://github.com/foomakers/pair/issues/374)).

- [`87b2d5b`](https://github.com/foomakers/pair/commit/87b2d5bb7adf043a8330c6b6b7e107a5aadd09e2) - Install into a repo that already has its own agent files ([#552](https://github.com/foomakers/pair/issues/552)):
  - `pair-cli install --skip-registries <names>` leaves registries out (e.g. `agents` keeps your `AGENTS.md`/`CLAUDE.md`); an unknown name exits 1 and lists valid ones.
  - Install now refuses an existing `CLAUDE.md` copy target too (before, a lone `CLAUDE.md` was overwritten silently). Use `--skip-registries agents` to keep it.
  - `/pair-assistant` asks keep/overwrite per file; overwrite backs up with `mv X X.bak`.

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - KB install, update and verification:
  - **Breaking:** `pair-cli update` now deletes installed files the Knowledge Base no longer ships, so the target matches what the transform produces ([#421](https://github.com/foomakers/pair/issues/421)). See the v0.4→v0.5 migration page.
  - **Breaking:** exit codes are reliable. `kb-verify`, `kb-info` and `kb-cache` exit non-zero on failure. `install`/`update` exit 1 on a per-registry copy failure or a no-op ([#447](https://github.com/foomakers/pair/issues/447)).
  - `install --source`/`update --source` honour the source KB's own `pair.config.json` registry declaration, on a guarded allowlist ([#447](https://github.com/foomakers/pair/issues/447)).
  - Writes are atomic: each registry target is staged and swapped in by rename, so concurrent installs/updates never leave a half-written tree ([#534](https://github.com/foomakers/pair/issues/534)).
  - Cache slots are keyed by source identity, so installing an external KB no longer corrupts the official KB cache for other projects ([#423](https://github.com/foomakers/pair/issues/423)).
  - `kb-info` reports installed vs current KB version, including git sources, and points to the migration page on drift ([#309](https://github.com/foomakers/pair/issues/309), [#444](https://github.com/foomakers/pair/issues/444)).
  - `kb-validate` accepts optional link patterns (`link_validation.optional_link_patterns`, `--optional-link-patterns`): a missing target that matches is a warning, not an error ([#445](https://github.com/foomakers/pair/issues/445)).
  - Two new registries install the Claude Code workflows (`.claude/workflows/`: `pair-implement-batch`, `pair-refine-batch`, `pair-loop`) and the delivery subagents (`.claude/agents/`), all `pair-` prefixed ([#219](https://github.com/foomakers/pair/issues/219), [#432](https://github.com/foomakers/pair/issues/432)).
  - Skills install flattened and prefixed, with `/command` references rewritten across runs. A skill's nested `references/` stays inside the skill ([#269](https://github.com/foomakers/pair/issues/269), [#411](https://github.com/foomakers/pair/issues/411)).
  - `.pair/working` (or the `working_path` override) is never a registry target, and a config that overlaps a reserved path is rejected ([#308](https://github.com/foomakers/pair/issues/308)).
  - `pair-cli package` quick mode uses the same defaults cascade as guided mode ([#349](https://github.com/foomakers/pair/issues/349)).
  - Fixes: `@pair/content-ops` ships as a runtime dependency, so KB commands no longer crash on a fresh npm install ([#358](https://github.com/foomakers/pair/issues/358)). `update` is self-consistent on the dogfooded root install ([#346](https://github.com/foomakers/pair/issues/346)). The download HEAD probe uses the injected HTTP client ([#518](https://github.com/foomakers/pair/issues/518)).

- [`87b2d5b`](https://github.com/foomakers/pair/commit/87b2d5bb7adf043a8330c6b6b7e107a5aadd09e2) - Keep choice survives `update` ([#552](https://github.com/foomakers/pair/issues/552)):
  - `install --skip-registries agents` now writes `"skipRegistries": ["agents"]` into the project's `pair.config.json`; `update` honours it (`skipping agents (from pair.config.json)`), so your own `AGENTS.md`/`CLAUDE.md` are no longer overwritten.
  - `update --skip-registries <names>` (same parser as install; names persisted). Unknown flag name exits 1; unknown name in config warns and is ignored.
  - Remove the name from `skipRegistries` to opt back in; the next `update` installs pair's files (backup only with `--persist-backup`).
  - An unparseable or non-object project `pair.config.json`, or a non-string-array `skipRegistries`, now makes install/update exit 1 naming the file (before: warn and continue).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - `pair-cli run`: run pair's delivery from the console on any engine:
  - `pair-cli run` executes a skill headless inside `pi`, `opencode` or `claude -p`, re-invoking it until the stop condition is met. The engine comes from `--engine`, then `pair.config.json`, then the default, and the resolved command is printed before anything runs ([#451](https://github.com/foomakers/pair/issues/451), [#459](https://github.com/foomakers/pair/issues/459)).
  - `--card <id>` coordinates one card through the whole delivery cycle stage by stage, with a fresh engine process per stage. It resumes from the step that is due. A card that is not ready falls back to preparation. `--pr <n>` enters at fix and review, and `--rounds` and `--run-id` are also available ([#487](https://github.com/foomakers/pair/issues/487), [#504](https://github.com/foomakers/pair/issues/504)).
  - `--root <id> --parallel <n>` fans out over a subtree as separate `run --card` processes. The limit is min(dependencies, `## Max Parallelism`, the flag), printed with every excluded card and the reason. Mutex resources are locked and released on Ctrl-C ([#491](https://github.com/foomakers/pair/issues/491), [#511](https://github.com/foomakers/pair/issues/511)).
  - Portable loop: `--watch`/`--interval` (default 10m, floor 60s) runs a fresh selection every iteration. `--filter`, `--assignee`, `--status` and `--max-iterations` work with `--parallel`, and `--root` is optional when `--filter` is set. Escalated and locked cards are skipped. The loop stops at the Stop Predicate, the iteration cap or Ctrl-C (exit 130/143), printing one line per iteration and writing an audit trail ([#522](https://github.com/foomakers/pair/issues/522), [#526](https://github.com/foomakers/pair/issues/526)).
  - Autonomy flags `--until`, `--prepare` and `--merge` set how far a card goes and which gates allow refinement or merge. The policy is printed once with its sources before any card is touched. Exit codes tell `escalated` (1) apart from `target-ready` (0) ([#521](https://github.com/foomakers/pair/issues/521), [#523](https://github.com/foomakers/pair/issues/523), [#525](https://github.com/foomakers/pair/issues/525), [#529](https://github.com/foomakers/pair/issues/529)).
  - `--profile`/`--workflow-config` pick the engine, model, effort and context per stage ([#488](https://github.com/foomakers/pair/issues/488), [#517](https://github.com/foomakers/pair/issues/517)). Cycle Hooks run around each stage ([#489](https://github.com/foomakers/pair/issues/489), [#519](https://github.com/foomakers/pair/issues/519)).
  - `--card --card-tags` routes tagged cards to the workflow named in `## Workflows`. Untagged cards are left alone ([#217](https://github.com/foomakers/pair/issues/217), [#474](https://github.com/foomakers/pair/issues/474)).
  - `--autonomous` also passes `$approval=auto` to composed skills that declare an approval round ([#464](https://github.com/foomakers/pair/issues/464), [#465](https://github.com/foomakers/pair/issues/465)).
  - `--engine pi` without pi installed points to `/pair-capability-setup-harness` ([#503](https://github.com/foomakers/pair/issues/503), [#512](https://github.com/foomakers/pair/issues/512)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Process, planning and domain-model skills:
  - **Breaking:** canonical macrostates (Draft → Ready → In Progress → Review → Done) with an n-m `## State Mapping` in way-of-working. `write-issue` takes `$status: Ready` instead of `Refined` ([#265](https://github.com/foomakers/pair/issues/265), [#337](https://github.com/foomakers/pair/issues/337)). Canonical DoR/DoD, plus a Control-State resolution in `/pair-next` that falls back to the DoR ([#340](https://github.com/foomakers/pair/issues/340), [#535](https://github.com/foomakers/pair/issues/535)).
  - `refine-story` is the single Draft → Ready path. It starts with a `grill(sync)` alignment gate and writes the classification into the story template ([#360](https://github.com/foomakers/pair/issues/360)). New `/pair-capability-grill` ([#267](https://github.com/foomakers/pair/issues/267)) and `/pair-process-brainstorm` ([#387](https://github.com/foomakers/pair/issues/387)). Plan skills triage extend-vs-create before writing ([#338](https://github.com/foomakers/pair/issues/338)). Generation reads the project's adoption before drafting ([#446](https://github.com/foomakers/pair/issues/446)).
  - Domain model: `context-map.md` template with inline maintenance ([#271](https://github.com/foomakers/pair/issues/271)), DDR ([#293](https://github.com/foomakers/pair/issues/293)) and analysis-log ([#339](https://github.com/foomakers/pair/issues/339)) record types.
  - **Breaking:** `map-subdomains`/`map-contexts` are now capabilities (`/pair-capability-map-*`) and `$scope` is required. How-to guides 04/05 are removed ([#272](https://github.com/foomakers/pair/issues/272)).
  - `/pair-next`: `--root`/`--filter` for scoped selection ([#249](https://github.com/foomakers/pair/issues/249), [#350](https://github.com/foomakers/pair/issues/350)), with any-of `--filter` plus `--assignee`/`--status` from the autonomy model ([#525](https://github.com/foomakers/pair/issues/525)), and `--mode analysis|implementation|review` to run a whole macro-phase ([#252](https://github.com/foomakers/pair/issues/252), [#536](https://github.com/foomakers/pair/issues/536)).
  - Publish-PR Hooks (`pre-publish` blocks, `post-publish` only logs) are read from `tech/automation.md`. A `mirror-realign` asset ships for repos with generated mirrors ([#419](https://github.com/foomakers/pair/issues/419), [#476](https://github.com/foomakers/pair/issues/476)).
  - `## Process Profile` (`default`/`poc`/`custom`) turns off process steps a project does not run ([#467](https://github.com/foomakers/pair/issues/467)). Package-local adoption overrides live in `<pkg>/.pair/` ([#537](https://github.com/foomakers/pair/issues/537)). Bootstrap gains a quick mode ([#408](https://github.com/foomakers/pair/issues/408)).
  - `/implement` closes by writing a checkpoint and handing off to `/pair-capability-publish-pr` in a clean subagent ([#270](https://github.com/foomakers/pair/issues/270), [#347](https://github.com/foomakers/pair/issues/347), [#359](https://github.com/foomakers/pair/issues/359)).
  - PM tools: Azure DevOps is supported end to end, including `setup-pm` ([#317](https://github.com/foomakers/pair/issues/317), [#481](https://github.com/foomakers/pair/issues/481)). The code host can differ from the PM tool ([#389](https://github.com/foomakers/pair/issues/389)). `write-issue`/`publish-pr` confirm board membership and resolve the assignee before writing state ([#404](https://github.com/foomakers/pair/issues/404), [#425](https://github.com/foomakers/pair/issues/425)).
  - Template overrides in `.pair/adoption/tech/templates/` are honoured by every skill ([#367](https://github.com/foomakers/pair/issues/367)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Release pipeline:
  - Every PR carries a changeset. `pnpm release <pre|rc|final> [--version X.Y.Z] [--dry-run]` plans a release on the pre, rc or final channel, and `version.yml`/`release.yml` run only on dispatch. Obsolete prereleases are cleaned up after a successful publish ([#541](https://github.com/foomakers/pair/issues/541)).
  - Internal: gate scripts moved into tested modules (`@pair/dev-tools`, `@pair/release-tools`). `format:check` covers the whole repo in CI and the pre-push hook. Gates for `llms.txt` drift, mirror equality and skill-local scripts. Smoke tests run pre-merge, including cross-platform and remote-source scenarios. Audit tech-debt cleared ([#330](https://github.com/foomakers/pair/issues/330), [#333](https://github.com/foomakers/pair/issues/333), [#334](https://github.com/foomakers/pair/issues/334), [#311](https://github.com/foomakers/pair/issues/311), [#412](https://github.com/foomakers/pair/issues/412), [#454](https://github.com/foomakers/pair/issues/454), [#477](https://github.com/foomakers/pair/issues/477), [#475](https://github.com/foomakers/pair/issues/475), [#377](https://github.com/foomakers/pair/issues/377), [#406](https://github.com/foomakers/pair/issues/406), [#531](https://github.com/foomakers/pair/issues/531), [#424](https://github.com/foomakers/pair/issues/424), [#500](https://github.com/foomakers/pair/issues/500), [#505](https://github.com/foomakers/pair/issues/505)).

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Skill corpus and distribution:
  - Native Claude Code channel: `/plugin marketplace add foomakers/pair`, then `/plugin install pair@pair`. The plugin ships one bootstrap skill, `/pair-assistant`, which installs `pair-cli`, runs it and then helps drive it. The full catalog still arrives through the CLI ([#277](https://github.com/foomakers/pair/issues/277), [#386](https://github.com/foomakers/pair/issues/386)).
  - Skill corpus overhaul: trigger-oriented descriptions, shared conventions extracted to KB references, progressive disclosure for implement/review/bootstrap, sharper completion criteria, router/catalog fixes, and an effectiveness standard with a trigger eval and conformance gate ([#319](https://github.com/foomakers/pair/issues/319), [#324](https://github.com/foomakers/pair/issues/324), [#325](https://github.com/foomakers/pair/issues/325), [#328](https://github.com/foomakers/pair/issues/328), [#329](https://github.com/foomakers/pair/issues/329), [#331](https://github.com/foomakers/pair/issues/331), [#332](https://github.com/foomakers/pair/issues/332), [#335](https://github.com/foomakers/pair/issues/335)).
  - Skill conventions moved to `guidelines/technical-standards/ai-development/skill-conventions/` ([#370](https://github.com/foomakers/pair/issues/370)).
  - Less context per session: slimmer skills and templates, template word limits, a shrink-discipline guideline, and `rtk` limited to review ([#316](https://github.com/foomakers/pair/issues/316), [#323](https://github.com/foomakers/pair/issues/323), [#539](https://github.com/foomakers/pair/issues/539)).
  - Fix: dataset `AGENTS.md` points at current adoption/KB paths ([#264](https://github.com/foomakers/pair/issues/264)).

### Patch Changes

- [`87b2d5b`](https://github.com/foomakers/pair/commit/87b2d5bb7adf043a8330c6b6b7e107a5aadd09e2) - Fixes from v0.5.0-pre.2 validation ([#552](https://github.com/foomakers/pair/issues/552)):
  - `update --persist-backup` and auto-rollback now cover copy targets such as `CLAUDE.md`, not only `AGENTS.md`.
  - KB 404 message keeps the prerelease (`KB v0.5.0-pre.1 not found (404)`).
  - Release CLI prunes tags deleted on origin before planning.

- [#545](https://github.com/foomakers/pair/pull/545) [`1470fd5`](https://github.com/foomakers/pair/commit/1470fd5eadf4bdecc1f51e9d7413b447ae924764) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: three gaps found driving [#543](https://github.com/foomakers/pair/issues/543) closed:
  - The cycle now moves the card to `In Progress`. `cycle-state.mjs activate-card` writes the board state mapped to `In Progress` in `## State Mapping` through the bound PM adapter and reads it back. Implement-phase calls it first.
  - `cycle-state.mjs publish` refuses a red-spec contract that the validator would reject one round later: a witness/control command it refuses as unsafe (for example a leading `bash`), `command-unsafe:<row>`, and a witness/control row with no runnable command, `row-not-runnable:<row>`. The red-spec skill now states the command shape.
  - Implement-phase and review-phase run the adopted `worktree-setup-command` (new `way-of-working.md` key) in a fresh worktree before any gate, and never symlink another checkout's `node_modules`/`dist`.

- [#544](https://github.com/foomakers/pair/pull/544) [`f965e52`](https://github.com/foomakers/pair/commit/f965e525e1e44dd898279c988cf4ba710ad689d5) Thanks [@rucka](https://github.com/rucka)! - Release validation suite aligned with v0.5: channel-aware CPs (`$CHANNEL` pre/rc/final), refreshed CLI/KB assertions, new CP11 (release pipeline) and CP12 (plugin marketplace), new smoke scenarios (`update-removes-files`, `inspect-commands`, run flags); release artifact smokes now test the artifact past install (`run-all.sh --binary` no longer replaced by the packaging preflight) ([#543](https://github.com/foomakers/pair/issues/543)). Increment 2: CP1/CP6 cases follow the v0.5 landing and docs IA (MT-CP102/105/106, new MT-CP114, MT-CP606, new MT-CP612).

- [#551](https://github.com/foomakers/pair/pull/551) [`9249ccf`](https://github.com/foomakers/pair/commit/9249ccf8290df2ecc3aca1ce017ab3feb2b4fa28) Thanks [@rucka](https://github.com/rucka)! - Smoke + release-validation coverage for the [#549](https://github.com/foomakers/pair/issues/549) fixes: scenarios for the adoption-free install, the package round-trip, `update --persist-backup`, `update-link --dry-run` and the `kb-info` corrupt-ZIP message; CP edits match shipped CLI behaviour ([#550](https://github.com/foomakers/pair/issues/550)).

- [#564](https://github.com/foomakers/pair/pull/564) [`ed2aade`](https://github.com/foomakers/pair/commit/ed2aade28d1db936ba43f44035b318962437e6d2) Thanks [@rucka](https://github.com/rucka)! - Docs and parser JSDoc: `--profile` / `--workflow-config` work with `--card`, `--root` or `--parallel`; removed the stale `--card`-only caveat ([#560](https://github.com/foomakers/pair/issues/560)).

- [`43d2f28`](https://github.com/foomakers/pair/commit/43d2f28c499d8ccc7c82980076a0abe681246aab) Thanks [@rucka](https://github.com/rucka)! - `pair-cli run`: a profile stage's `effort` now reaches `claude` (`--effort`) and `codex` (`-c model_reasoning_effort`, `xhigh`/`max` mapped to `high`); engines without a verified flag warn once and the table marks the stage `ignored`. `--profile` / `--workflow-config` now work with `--root` / `--parallel` / `--watch` and are forwarded to every child card; an unknown profile halts `profile-unresolved` before any child spawns.

- [#549](https://github.com/foomakers/pair/pull/549) [`fcbe1be`](https://github.com/foomakers/pair/commit/fcbe1be4976bea3232951c6ed7a13af15a2d46cc) Thanks [@rucka](https://github.com/rucka)! - v0.5 blockers from pre.1 validation ([#548](https://github.com/foomakers/pair/issues/548)):
  - A fresh install no longer ships pair's own `tech/automation.md` or decision logs, and no `mirrors:regenerate` hook (a conformance test guards the dataset adoption).
  - `package` without `--layout` validates and packs the same layout (default `target`), packages the canonical copy only, and unflattens skills to `<category>/<name>` with links rewritten, so `kb-verify`, `kb-validate --layout source` and `install --source` round-trip. `kb-verify` finds file registries (`AGENTS.md`).
  - `package --help` and docs show `--pkg-version`, never `--version`.
  - `update --persist-backup` keeps `.pair/backups/`.
  - `update-link --dry-run` prints what would change (or "No changes") and modifies nothing.
  - `kb-info <corrupt.zip>` exits 1 with `Invalid ZIP archive: <path>`.
  - A custom KB URL download message names no CLI version.

- [`41362af`](https://github.com/foomakers/pair/commit/41362af878662ff59a7d5f9f3481070878085c86) - Documentation website:
  - Information architecture rebuilt: a hub page, `guides/` dissolved, duplicates removed, and the staleness gate extended ([#315](https://github.com/foomakers/pair/issues/315), [#275](https://github.com/foomakers/pair/issues/275)).
  - Migrations section with the v0.4→v0.5 page, checked by dogfooding it on pair ([#266](https://github.com/foomakers/pair/issues/266), [#337](https://github.com/foomakers/pair/issues/337), [#354](https://github.com/foomakers/pair/issues/354), [#538](https://github.com/foomakers/pair/issues/538)).
  - New pages: delivery-cycle reference with diagrams ([#530](https://github.com/foomakers/pair/issues/530)), risk-driven delivery operations ([#533](https://github.com/foomakers/pair/issues/533)), quality-gates configuration reference ([#375](https://github.com/foomakers/pair/issues/375)), unattended-delivery tutorial, Claude Code Web guide ([#442](https://github.com/foomakers/pair/issues/442)), Codex harness guide ([#516](https://github.com/foomakers/pair/issues/516)). PM-tools pages rewritten problem-first ([#478](https://github.com/foomakers/pair/issues/478)).

- Updated dependencies []:
  - @pair/content-ops@0.5.1
  - @pair/knowledge-hub@0.5.1

## 0.4.3

### Minor Changes

- 89e03be: feat: publish @foomakers/pair-cli to npmjs.org (#181)
  fix: wire --config through dispatch path for update and install (#186)
  fix: depth-aware link rewriting in target-layout packaging (#187)
  fix: bypass cache when --source/customUrl is provided (#189)
  fix: normalize include paths in buildCopyOptions to match resolveBehavior keys

### Patch Changes

- @pair/knowledge-hub@0.4.3

## 0.4.2

### Patch Changes

- a698478: Fix package validation to respect `--layout` target resolution.
  - @pair/knowledge-hub@0.4.2

## 0.4.1

### Patch Changes

- c53b8cf: Release v0.4.1 — Website, Docs & Brand Identity

  ### Website
  - **Landing page** with brand identity, demo video, and accessible design
  - **Full-text search** powered by Orama (client-side, zero external deps)
  - **Vercel hosting** with automatic preview deploys on PRs

  ### Documentation
  - **Getting Started** guides for solo devs, teams, and organizations
  - **4 tutorials**: first project, existing project, team setup, enterprise adoption
  - **6 how-to guides**: CLI workflows, install from URL, customize KB, adopter checklist, troubleshooting, update links
  - **Reference**: CLI commands, 31 skills catalog, KB structure, configuration
  - **Customization**: how to adopt pair, customize templates, scale to teams and orgs
  - **Developer Journey**: step-by-step from induction to execution
  - **Integrations**: Claude Code, Codex, Cursor, GitHub Copilot, Windsurf
  - **PM Tools**: Filesystem, GitHub Projects, Linear
  - **Contributing**: dev setup, architecture, skills authoring, KB guidelines, release process
  - **FAQ**: 22 answers across 6 categories

  ### CLI
  - **llms.txt support**: auto-generates `.pair/llms.txt` on install/update; website serves `/llms.txt` and `/llms-full.txt` for LLM-friendly discovery
  - **New branding**: pair logo and tagline shown on every CLI command

  ### Fixes
  - Search now works correctly on all docs pages
  - Navigation no longer loops on section index pages

- Updated dependencies [c53b8cf]
  - @pair/knowledge-hub@0.4.1

## 0.4.0

### Minor Changes

- f9a4878: Add organizational KB packaging (--org flag) and kb-info command

### Patch Changes

- @pair/knowledge-hub@0.4.0

## 0.3.0

### Minor Changes

- ba651dd: Prepare release `0.3.0`.

  Highlights:
  - Install KB from URL, local ZIP, or local directory with resume support,
    progress reporting, and SHA256 validation.
  - Add `pair package` command to create validated KB ZIP packages with manifest
    and checksum generation for distribution.
  - Introduce `pair update-link` command to validate and convert KB links
    (relative/absolute) and provide CI-friendly dry-run and verbose modes.
  - Replace boolean `--verbose` flags with explicit `--log-level <level>` across the CLI. Migration: use `--log-level debug` where you previously used `--verbose`. (Note: backward-compat alias not added in this release.)
  - Separate KB dataset release workflow and auto-download/cache manager
    for runtime KB consumption.
  - Multiple UX and reliability improvements: retry logic, TTY detection,
    streaming downloads, and improved error messages.
  - Minor fixes.

  This release is backward compatible and focuses on KB distribution and
  packaging features for adopters and teams managing private KBs.

### Patch Changes

- Updated dependencies [ba651dd]
  - @pair/knowledge-hub@0.3.0

## 0.2.0

### Minor Changes

- # Release v0.2.0 - Enhanced CLI Distribution & Documentation

  ## 🚀 New Features

  ### GitHub Packages Publishing Support (#20)
  - **CLI Distribution**: Added automated publishing to GitHub Packages registry
  - **Release Automation**: Complete CI/CD pipeline for packaging and publishing
  - **Package Validation**: Comprehensive smoke testing for published artifacts
  - **Token Authentication**: Proper GitHub Packages authentication and permissions

  ### Enhanced Knowledge Hub Organization (#35)
  - **3-Level Guidelines Structure**: Reorganized guidelines into infrastructure, quality-assurance, technical-standards, and user-experience
  - **Comprehensive Documentation**: Added detailed guidance across all technical areas
  - **Improved Navigation**: Updated internal links and documentation structure
  - **Quality Assurance**: Added PR QA checklist and audit reports

  ## 📚 Documentation & Support (#24)

  ### Complete Support Infrastructure
  - **Installation FAQ**: Categorized troubleshooting for common installation issues
  - **Support Documentation**: Clear escalation paths and contact information
  - **Diagnostic Tools**: Automated environment diagnostic script (`scripts/diagnose-install.sh`)
  - **Platform Coverage**: Comprehensive guidance for macOS/Linux/Windows permission issues
  - **Environment Management**: Support for nvm/volta Node version conflicts
  - **Network Issues**: Offline and network-restricted installation options

  ### Enhanced CLI Documentation
  - **Updated README**: Added comprehensive Support & FAQ sections
  - **Getting Started**: Improved documentation and links in root README
  - **Link Validation**: Extended CI workflow for documentation link checking

  ## 🔧 Technical Improvements

  ### CLI Enhancements
  - **Diagnostic Logging**: Added `PAIR_DIAG` environment variable for troubleshooting
  - **Release Detection**: Improved knowledge-hub dataset path resolution
  - **Error Handling**: Better error messages and diagnostics
  - **Configuration**: Enhanced config validation and loading

  ### Development Workflow
  - **Automated Publishing**: GitHub Packages integration in release workflow
  - **Quality Gates**: Comprehensive testing and validation pipeline
  - **Artifact Verification**: Smoke testing for both manual and npm artifacts

  ## 🏗️ Infrastructure

  ### Package Management
  - **Registry Configuration**: Added GitHub Packages publishConfig
  - **Metadata Validation**: Enhanced package.json with proper registry settings
  - **Distribution Modes**: Support for both manual ZIP and npm package distribution

  This release significantly improves the CLI distribution infrastructure, provides comprehensive user support resources, and establishes a robust foundation for future development with enhanced documentation and automated publishing workflows.

### Patch Changes

- Updated dependencies
  - @pair/knowledge-hub@0.2.0

## 0.1.0

### Minor Changes

- 324000b: v0.1.0-team-adopter.1 — Internal alpha (CLI only)

  Summary
  - This is an internal alpha release of the `pair` CLI for team testing and feedback.
  - Not a public release and not v1 — intended for rapid iteration by internal testers.

  What’s included
  - `@pair/pair-cli` (CLI): initial feature release for installing and managing documentation/knowledge assets.
  - This changeset does NOT publish private workspace packages (`@pair/knowledge-hub`, `@pair/content-ops`) to npm. The knowledge dataset may be included in the manual bundle (ZIP) distributed with this release.

  High-level changelog
  - `@pair/pair-cli` bumped (minor): initial internal alpha feature set and CLI packaging.

  How to get and verify the artifact
  - Preferred (manual bundle): download the attached ZIP (example name: `pair-cli-manual-v0.1.0-team-adopter.1.zip`) and verify the checksum file `pair-cli-manual-v0.1.0-team-adopter.1.zip.sha256`.
  - To run locally after extracting the bundle:
    - Unix/macOS: `./pair-cli --help` `./pair-cli install --list-targets` `./pair-cli --version`
    - Windows: `pair-cli.cmd --help`

  Suggested tests (what to exercise)
  - CLI sanity: `--version`, `--help`, `install --list-targets`.
  - Install flow: run `pair-cli install` in a disposable folder and inspect created files.
  - Update flow: run `pair-cli update` against an existing install and verify link correction/overwrites.
  - Config validation: `pair-cli validate-config` with default and malformed configs.
  - Edge cases: non-empty target folder behavior, missing source paths.

  Known limitations
  - Internal alpha: expect UX rough edges, incomplete error messages, and possible breaking changes in subsequent releases.
  - Dataset/manual bundle is a separate artifact and is not an npm package bump for private workspace packages.

  Artifact naming guidance
  - Artifact: `pair-cli-manual-v0.1.0-team-adopter.1.zip`
  - Checksum: `pair-cli-manual-v0.1.0-team-adopter.1.zip.sha256`

  Contacts & reporting
  - Contact: see `author` in `apps/pair-cli/package.json` or open issues in this repository. Include OS, command, output, and artifact checksum when reporting bugs.

### Patch Changes

- @pair/knowledge-hub@0.1.0
