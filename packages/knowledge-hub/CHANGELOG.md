# @pair/knowledge-hub

## 0.6.0

### Minor Changes

- [`1f55f30`](https://github.com/foomakers/pair/commit/1f55f300dff86e7ca5d11fb887eed4dadcfdaddf) Thanks [@rucka](https://github.com/rucka)! - delivery cycle: owner-approved correction of a wrong sealed oracle (`cycle-state approve-correction`, host-verified maintainer approval routed through the existing successor seal) and a preparation-failure report (refusal, worktree/branch, local vs pushed state, PR, recovery) on console and in the run directory.

- [`d17f000`](https://github.com/foomakers/pair/commit/d17f000be58f43c52cc47e931eb8ef16e44ed81b) Thanks [@rucka](https://github.com/rucka)! - Share pair-next's adoption-driven control-state resolver with pair run. Ship the resolver in installed skills and the CLI bundle; preserve mapped-state precedence, DoR diagnostics, and out-of-process reporting.

- [`764052d`](https://github.com/foomakers/pair/commit/764052d039910f681afe70566ab57416a8197302) Thanks [@rucka](https://github.com/rucka)! - Workflow profiles now resolve per-stage engines, models, effort and context across `pair run` and in-session skills. `run.defaults` and `run.agents` provide general and per-engine defaults beneath profile settings; runner commands and arguments are passed literally.

  Default profiles may be selected per execution engine. Host-gap remedies preserve the selected profile and compatible engine settings.

  Fresh dataset installs include six Claude/Codex profiles and seed per-engine medium defaults. Existing project config and customized profiles are preserved on install/update.

- [`04da284`](https://github.com/foomakers/pair/commit/04da28444c0bebba8905df00ec28dbd6959bbe13) Thanks [@rucka](https://github.com/rucka)! - Add `testing/test-strategy/fast-tests.md` and the report-only skills `analyze-test-speed` and `analyze-test-prune` (open a card only after an explicit yes).

- [`0b2c0fd`](https://github.com/foomakers/pair/commit/0b2c0fdff7626b6f1e190937433f9bebd1523058) Thanks [@rucka](https://github.com/rucka)! - Keep story board membership, PR status, DoD, and epic content aligned through the bound PM adapters; add a report-only board audit with explicit repair. Update existing canonical and linked epic child checkboxes in place while preserving surrounding prose. Authorize PR board transitions by same-repository identity, a closing link or branch reference, and the triggering sender's current write permission. Exclude development authorization evidence from CLI installation. Scope board membership and status to the adopted view (GitHub project, Linear project view, Azure area path); converge closure without completion on the native close, writing a board column only when `not-planned-state` is adopted; initialize an empty status; link split PM ids through one `Refs:` line that must resolve to a card; read large backlogs page by page with errors free of card text; enumerate Azure Scrum and adopted story types; record each audit repair as a manual unblock in delivery telemetry. Resolve the GitHub board from `pm-project` (full title or number) or the one project linked to the repository, never from prose; derive PR-event transitions from every linked PR so a superseded unmerged PR never closes a card; read the PR listing once per audit; redact argv values from host errors; follow the adopted Azure Done state. Share one PR→card link grammar between the board workflow and every code host's `linkedPr`; report an unconfigured board as a skip with a notice instead of failing the job; keep board-resolution errors from resetting a card's status. Count only same-repository PRs as card links, and route external ids such as `AB#N` through `Refs:` only. A PR links at most one card: several distinct links are ambiguous and sync nothing. Report an ambiguous PR link as a `pr-link-ambiguous` gap instead of dropping the card.

- [`cec671f`](https://github.com/foomakers/pair/commit/cec671fd466e541fcf2f33d86031f5258f4cc7fc) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: process faults never block a run. Stop catalogue (class + scripted resume), publish-time contract identity check, process faults exempt from card budgets, `cycle-state.mjs reset-group`, driver auto-recovery (dirty stash, base sync by merge, dead dispatch, idle timeout, seal-not-pushed, gate flake). Part of [#641](https://github.com/foomakers/pair/issues/641).

  Publish refusals carry a typed `processFault`; `resolve` bounds process retries by `autoRecoveryRounds`; `base-sync --dir` guards the latest seal from the run directory and custody's `parent-not-base` names the sync step.

- [`4d44010`](https://github.com/foomakers/pair/commit/4d44010de472122b01e2d7afaf85aa5907682715) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle: a maintainer's verified decision comment resumes a parked run ([#647](https://github.com/foomakers/pair/issues/647)). `cycle-state.mjs decisions` reads the card's and the PR's comments (one fenced `maintainer-decision` JSON block, parsed rigidly) and accepts only the adopted maintainer, authenticated by the host; `resolve` names every stop's `block` and consumes the newest decision for it (`decide`, `amend`, `override`, `reset`) — no `supersede` chain, no head move. Custody overrides are derived from verified override comments; a reset re-seals through the independent seal path. A finding overlapping a recorded decision parks `decision-conflict` before any preparation; a missing policy is read fail-closed, recorded as a contract assumption and an Assumption comment on the card. `pair run` picks decisions up before every resolve and prints the decision block. Breaking: `--maintainer` is no longer accepted by `apply-scope-decisions` and `approve-correction`.

- [`e67c96f`](https://github.com/foomakers/pair/commit/e67c96ffe32f90f246c5a75a6f037be47c29707f) Thanks [@rucka](https://github.com/rucka)! - Workflows described in YAML, first slice: `pair-cli run <workflow> --card <id>` runs a workflow file of typed steps (`implement`, `review`, `generic`) one step at a time in the card's worktree. New package `@pair/workflows` (grammar v1, one validator, step kinds, the `next` / `record` engine, the dispatch message); `pair-cli` is its host. The workflow is validated before any launch (`--dry-run` validates and launches nothing); each step returns a JSON result checked against its kind (`invalid-result`, `no-result`); a `review` that answers `ok` with a blocking finding or the verdict `changes-requested` is refused as `invalid-result`, and a `failed` review carries its verdict, reviewed head and findings; a failed step exits 1, a step that needs a person parks the run with the resume command, `--restart` starts over; the run directory holds the lock, the frozen workflow and `state.json`. Ships the `quick` workflow (it names no gate, so it validates on any Custom Gate Registry; a project copy lists its own under `with.gates`), the grammar and kind references, and a unique `Key` column in the Custom Gate Registry, whose `Key` and `Command` cells are read as Markdown writes them (inline code without its backticks, `\|` as a pipe of its cell). `pair-cli run --card <id>` with no workflow name is unchanged.

- [`72b7b47`](https://github.com/foomakers/pair/commit/72b7b471bd1ac8991ee1de191668081285d93fd0) Thanks [@rucka](https://github.com/rucka)! - `pair run` telemetry traces every step live ([#661](https://github.com/foomakers/pair/issues/661)): a `start` record before each stage spawns, an `end` with outcome, cause, duration, tokens, effective model/effort/context and cost (tokens × the price table in `automation.md` `## Telemetry`, else `not measured`), run events (`recovery-round`, `park`, `halt`, `pr-opened`), one `end` on a signal or crash, and a synthetic `lost` end for orphan stages of a dead pid at the next run. The `card` record lists each stage and totals per runner and per model across runs. `telemetry:report` is per-card by default and takes `--by run|runner|model|step|epic|engine`. Schema versioned (`schema: 2`); legacy `stage` records read as `end`.

- [`188d115`](https://github.com/foomakers/pair/commit/188d115b884d75fb8d16cf6443278d19bef25fb1) Thanks [@rucka](https://github.com/rucka)! - Add bounded workflow loops with round-aware state and telemetry, `--more-rounds` resume, and per-loop `max` configuration overrides.

- [`834e878`](https://github.com/foomakers/pair/commit/834e87879e2bbfc5bafaf0a351e140fb34f02b70) Thanks [@rucka](https://github.com/rucka)! - Workflow runs take a configuration: engine, model id and effort per step, chosen with `--config`, the `workflows` key of `pair.config.json` or `--config-override`, frozen in the run (`--reconfigure` replaces it). A workflow declares `aliases` (default engine, model, effort) that its steps cite with `alias`; a configuration defines them (`quick`: `build`, `judge`). Eight shipped configurations (six profile equivalents, base `claude` and `codex`); the key `telemetry`. The analysis script reads one run with `--run` even when another is unreadable, lists unknown token entries in a cost, and a failed run resumed without telemetry loses its closing record. A workflow run needs no `--autonomous`: the engine always runs with its own bypass arguments and only an escalation stops it; the flag is accepted and has no effect. The host sets the card's board state from the step kind through the adopted state mapping (implement, fix: In Progress; review: Review); the step key `state: <macrostate>|none` overrides it; the write is the adapter's membership, a read that confirms it, then the Status field read back; a failed write is a warning.

- [`42e654e`](https://github.com/foomakers/pair/commit/42e654ef2aacb36c1bc04d114a6434b4601ef84f) Thanks [@rucka](https://github.com/rucka)! - Run repository, user and plugin skills in workflow steps. Configure the skill name per step and engine, and pass text arguments through the engine's invocation format.

- [`cb921ff`](https://github.com/foomakers/pair/commit/cb921ff99857b9bb5db37d9b3ca067991dd01acd) Thanks [@rucka](https://github.com/rucka)! - Add workflow authoring skill and grammar discovery commands.

- [`50e9733`](https://github.com/foomakers/pair/commit/50e97338ed2a16f71db23d3e8cd0d47d6b065658) Thanks [@rucka](https://github.com/rucka)! - Run the YAML refinement workflow on selected cards with prerequisite scheduling, configurable parallelism, resumable outcomes and tracker read-back. Retire the Claude Code refinement batch script.

- [`750ff20`](https://github.com/foomakers/pair/commit/750ff2066fdcb062980f10d0530756e6693f4eaa) Thanks [@rucka](https://github.com/rucka)! - Workflow kinds `gate`, `approval`, `merge` run by the host with no agent; key `when` and step state `skipped`; validator warnings for a `merge` without approval, review or head check; `quick` skips `fix` when the review is approved.

- [`2301ff6`](https://github.com/foomakers/pair/commit/2301ff6ff77e3904d4d8a868dec6955d88febfa2) Thanks [@rucka](https://github.com/rucka)! - Run YAML workflows in a coding session with `/pair-workflow-run`. Interactive steps run in the conversation, ordinary steps use subagents, and gates, approvals and merges use the workflow host. Resume the same saved run in the session or terminal. The shared bundle validates and describes workflows and records measured or estimated session telemetry when enabled.

- [`ba14e0a`](https://github.com/foomakers/pair/commit/ba14e0aa411fc326f6467382233f247bc5f06a7f) Thanks [@rucka](https://github.com/rucka)! - Telemetry per step of a workflow run, switched on by flag: `pair-cli run <workflow> --card <id> --telemetry` writes `telemetry.jsonl` in the run directory, one record per execution of a step (identity, kind, host, engine, model, times, tokens, outcome, attempt) and one closing record whose totals are the sums of the step records. Every token count (`read`, `cached`, `written`) carries its `source`: `measured` from the engine's usage, `estimated` from the exchanged text for a host that cannot measure (a lower bound, `cached` unknown), or `unknown`. Off by default and with `--no-telemetry`; a record that cannot be written never fails a step. New read-only skill `/pair-capability-analyze-workflow-runs`: its script answers cost, time, passes, comparison and trend, each number with its origin, never comparing measured with estimated values; without a price row cost reads "not calculated". Also: `--restart` now starts over a run whose `state.json` cannot be read, and a workflow key named like an `Object.prototype` member (`constructor`, `toString`, `__proto__`) is refused as unknown.

- [`1a3d655`](https://github.com/foomakers/pair/commit/1a3d655b98d54558ec39bbc1183f28329b091c6c) Thanks [@rucka](https://github.com/rucka)! - Configure when workflow agents start fresh, receive a bounded handoff or resume the previous session. Reviews default to fresh context. Add literal instructions with `prompt` and position them with `prompt-at`.

- [`f05f474`](https://github.com/foomakers/pair/commit/f05f47463c9c4e9a08345cc5cde1c111758d0b7c) Thanks [@rucka](https://github.com/rucka)! - Ship delivery and full workflows with review convergence telemetry.

- [`5e6d2d5`](https://github.com/foomakers/pair/commit/5e6d2d5f29c6d20b0543d8a46f4309e21a267660) Thanks [@rucka](https://github.com/rucka)! - Run delivery workflows over a root and configure a default workflow. Migrate legacy loop invocations to `pair run delivery --root <epic>`; removed loop flags and the `pair-loop` skill are no longer supported.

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

- [`373b364`](https://github.com/foomakers/pair/commit/373b36484f9001969e1ef911e14432717febd82a) Thanks [@rucka](https://github.com/rucka)! - Publish before-and-after screenshots for UI changes with capture SHAs and a replay command. Show available captures alongside per-side failure details. Refresh the Screenshots section while preserving unrelated PR text.

- [`fce4470`](https://github.com/foomakers/pair/commit/fce4470f50167fd4273d0603b6dc546b1ddeb428) Thanks [@rucka](https://github.com/rucka)! - Publish one verified flow recap for new PRs that change a decision, transition, or handoff. Link every branch to pinned source. For existing GitHub PRs, propose a scoped edit for the maintainer to apply.

- [`3479598`](https://github.com/foomakers/pair/commit/3479598dce169ec138e3a756804d691f60893775) Thanks [@rucka](https://github.com/rucka)! - Link planned story decisions to Implemented pull request recaps and revision-pinned review findings. Keep finding evidence in the local report when the review round suppresses publication.

- [`0521462`](https://github.com/foomakers/pair/commit/0521462bb5608fbbe58f9e06226eb96bedcd2e04) Thanks [@rucka](https://github.com/rucka)! - Select a reusable named capability provider map from a workflow review step. Dry-run shows the selected file and each resolved review binding before execution. Two shipped example workflows share a map so one binding edit applies to both reviews.

- [`151b44c`](https://github.com/foomakers/pair/commit/151b44cfcce86c6abd6155244796de6712c4350b) Thanks [@rucka](https://github.com/rucka)! - Configure versioned request and result prompts for a named review capability binding. Pair resolves the prompts before launch, validates the completed result against the slot contract, and records the installed skill and prompt revisions in the coupling review.

- [`f8ed81a`](https://github.com/foomakers/pair/commit/f8ed81a44c76704184ccb2ab5357c3c12e3b09fa) Thanks [@rucka](https://github.com/rucka)! - Resume interrupted workflow runs automatically by stop reason: retry, credits cool-off or stay stopped, with a per-step budget. Add `--no-resume` to opt out.
  Let the CI fact read wait up to 3 minutes instead of 30 seconds when GitHub is slow.

- [`cf23b75`](https://github.com/foomakers/pair/commit/cf23b7566e63ac4e5ddcbfdd9706e83610b6977c) Thanks [@rucka](https://github.com/rucka)! - Declare a step `prompt` as literal text or `{text|file, at}`; files resolve relative to the declaring workflow inside the project. `prompt-at` is removed: use `prompt.at`.

- [`e930c72`](https://github.com/foomakers/pair/commit/e930c7295617dbd74dabe1814f60f333c15c6d93) Thanks [@rucka](https://github.com/rucka)! - Add `pair-workflow-run`, one generic Claude Workflow tool script that runs any pair workflow on one or more cards. The shared workflow script accepts `--host claude-workflow` on `start` and `resume` and records it per executed step.

- [`790616d`](https://github.com/foomakers/pair/commit/790616d5a99def3580334ff549702aea508d3957) Thanks [@rucka](https://github.com/rucka)! - Cycle worktrees use a repository-scoped default root. A top-level `pair.config.json.worktreeRoot` or explicit root selects a direct path; foreign Git worktrees stop for manual resolution.

- [`719b084`](https://github.com/foomakers/pair/commit/719b0843ea28716521e37916dbcfb92dd4a50d88) Thanks [@rucka](https://github.com/rucka)! - pair-loop: tier-1 in-harness fan-out via bound subagent realization (Codex root-level `--root` runs); ADR-021 amended

### Patch Changes

- [`e7c1926`](https://github.com/foomakers/pair/commit/e7c1926cc26e0d1a0b1b3afe53d56c9a68ea3c6e) Thanks [@rucka](https://github.com/rucka)! - Clarify how refinement and PR classification attribute a change to its responsible subdomain. The bounded context template now identifies the owner of borrowed terms.

- [`42a7e5b`](https://github.com/foomakers/pair/commit/42a7e5b79d6d0242577e367b98ab1d02a762754c) Thanks [@rucka](https://github.com/rucka)! - Publish PRs with tool-owned native story links and exact association readback. Preserve split cross-links and report unsupported or unverified linking.

- [`d7d5448`](https://github.com/foomakers/pair/commit/d7d544880bf6f0a4af00e89196fb124dd454a6d8) Thanks [@rucka](https://github.com/rucka)! - run: a candidate whose tier disagrees with its risk labels is blocked with its reason (printed) instead of failing the whole selection; other eligible cards continue. classify: review context projects the final risk tier to the linked card with read-back, unconfirmed propagation reported.

- [`cbb8214`](https://github.com/foomakers/pair/commit/cbb8214b6ae1b6e8c5a708070bd4ba164f4ac9d4) Thanks [@rucka](https://github.com/rucka)! - run --root / loop / implement: one dependency grammar (canonical field, line-start `Depends on #N`, `Blocked by #N`); dependency-blocked cards are excluded before preparation, unrecognised declarations fail closed with repair guidance.

- [`a670d19`](https://github.com/foomakers/pair/commit/a670d193f81209014f0b244c85792cc90b5f40ee) Thanks [@rucka](https://github.com/rucka)! - Retry transient host reads, including connection resets and I/O timeouts, up to four attempts within 30 seconds. Reconcile uncertain marker writes and merges by read-back; park exhausted delivery cycles with a resume token instead of discarding stage work.

- [`f5e2480`](https://github.com/foomakers/pair/commit/f5e2480bfe1bf2522f9f371e727c5a39efda4442) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.

- [`811a8fb`](https://github.com/foomakers/pair/commit/811a8fb13f13fe91fdc55ce4e5531a13b98414be) Thanks [@rucka](https://github.com/rucka)! - run: codex converges like claude — repair attempt numbers derive from the red-spec handoff count (no stale-write), failed-attempt strays are stashed before prepare attempt > 1, seal adds the prettier ignore entry for RED manifests, codex final result is read from `--output-last-message` when the stream's last message is not the result JSON, instruction-style packets state the role `tools:` allowlist, prepare carries the validator's enumerate-first checklist, opt-in `PAIR_CODEX_HOME` isolates codex from user skills/MCP config.

- [`030e205`](https://github.com/foomakers/pair/commit/030e20567817b689cbb972afc6acd5fe30f28a97) Thanks [@rucka](https://github.com/rucka)! - Fix pull request alignment failing with `git ls-files failed` on worktrees whose ignored files (for example `node_modules`) list above 1 MiB. A git spawn error is now named in the reported reason.

- [`4749b07`](https://github.com/foomakers/pair/commit/4749b07360011f84948714d10d01ac7607c70ba0) Thanks [@rucka](https://github.com/rucka)! - Shorter descriptions for seven skills (next, implement, publish-pr, classify, record-decision, refine-story, plan-epics): −586 description bytes, bodies unchanged, trigger evals measured before and after.

- [`0eed99f`](https://github.com/foomakers/pair/commit/0eed99ffa5e9be1a1bdb306b51f30b1ef4cb673f) Thanks [@rucka](https://github.com/rucka)! - Delivery cycle follow-ups ([#641](https://github.com/foomakers/pair/issues/641)): `verify-chain --base` accepts a ref (resolved to its merge-base sha) for a PR-entry first review; `supersede` reads the run's own PR, so a PR-entry run never restarts at `implement a0`; a preparation refused `unprovable`/`split-required` re-reviews a PR head moved by an out-of-cycle commit; a maintainer `preparation-waiver` (host-verified, via `approve-correction`) waives an `unprovable` flake finding without touching custody. Repo: hooks scrub inherited `GIT_*`; prettier wrappers honour the root `.prettierignore` (sealed RED manifests).

- [`205dd12`](https://github.com/foomakers/pair/commit/205dd121921d33cbc00c3b8dd26cdcee9d9a8cfb) Thanks [@rucka](https://github.com/rucka)! - Record manual in-session delivery steps (`pair-cli telemetry step|card`, `source: manual`) and correct the card outcome; card spend split by source, overlap counted once.

- [`834e878`](https://github.com/foomakers/pair/commit/834e87879e2bbfc5bafaf0a351e140fb34f02b70) Thanks [@rucka](https://github.com/rucka)! - The card state set by a workflow step only moves forward (a card in Review stays in Review through `fix`). Base configuration `claude` judges on Sonnet medium; `claude-cheap` and `codex-cheap` build and fix on the lightest model.

- [`8366b52`](https://github.com/foomakers/pair/commit/8366b52f15cb6673fb3aad729524524aa4d3e07d) Thanks [@rucka](https://github.com/rucka)! - Recover validator outcomes, remediation preparation, failed seals and publication diagnostics while preserving sealed evidence. Reject recovered preparation heads that omit the reviewed commit and preserve mismatch diagnostics when recovery refuses.

- [`dd6ea84`](https://github.com/foomakers/pair/commit/dd6ea84becc4400311fe5cf31165257adb0d07f1) - cycle: a custody override survives a reset that archived its block; a `.github/workflows/**` commit above a doc seal is the overridable `manual-infra-commit` (other code stays `doc-code-change`); `resolve` moves superseded-epoch handoffs of the dispatched phase to `reset-<date>-*` and logs them; `pair run` takes a per-card `<runDir>/run.lock` (a second run from another checkout or under an adopted run id exits `run-locked` with pid and host; from the same checkout the card lock still skips it `run-in-progress`; dead same-host pid taken over); a failing remote check of the obligation's gate on the PR head replaces a local `unprovable` refusal with `remote-check-failed` (check, sha, url).

- [`72b8c82`](https://github.com/foomakers/pair/commit/72b8c824706e366714c3d3ea9d07386e3db96293) Thanks [@rucka](https://github.com/rucka)! - Recognize Oxlint diagnostics in RED snapshot package lint and use Oxlint for the Pair workspace lint commands.

- [`b23dd54`](https://github.com/foomakers/pair/commit/b23dd543b9cbdf983248bce6b70d3b499241c0c5) Thanks [@rucka](https://github.com/rucka)! - Expand reusable workflows before validation and execution, including preview and frozen resume.

- [`db02408`](https://github.com/foomakers/pair/commit/db024081bdd6d2e3591e8a96d5f5185994486713) Thanks [@rucka](https://github.com/rucka)! - `/pair-capability-write-issue` no longer assigns a card on create: `default-assignee` applies on update and to pull requests; cards are assigned when development starts.

- [`1674bbf`](https://github.com/foomakers/pair/commit/1674bbf3e784e68084a50a97ec20bd2bbb46119a) Thanks [@rucka](https://github.com/rucka)! - Document 47 process capability slots, their built-in providers and absence behavior. Define the versioned provider contract and walk through review coupling with the built-in and an installed local adapter.

- [`434651d`](https://github.com/foomakers/pair/commit/434651dd717744895bc06e797569bc42ac2402cd) Thanks [@rucka](https://github.com/rucka)! - Select an installed coupling assessor through project adoption or a review invocation. Review validates the selected provider and reports its binding source with its verdict and findings.

- [`3839fad`](https://github.com/foomakers/pair/commit/3839fad58fd637e24371d4b14702aa0aa3fd1290) Thanks [@rucka](https://github.com/rucka)! - Resolve installed capability providers at process call sites and validate their results before handing work to the next step. Diagnostics identify invalid bindings, provider failures and incomplete outputs. Each caller retains its gates and its documented behavior when the unconfigured default is absent.

- [`b00569c`](https://github.com/foomakers/pair/commit/b00569c6911a3b0bc0ce409a9c4b96163f3ccd87) Thanks [@rucka](https://github.com/rucka)! - workflows: a `classify` step declares one source (script, prompt or skill) and its outputs, stored under its step id; the host runs scripts with JSON on stdin and stdout; a rejected agent result is retried with its per-field validation detail. The kind writes no label: shipped `refinement` classifies during refinement.

- [`22fbf5e`](https://github.com/foomakers/pair/commit/22fbf5ecb16168b1f3b9fe5deb71ef3d53da39dc) Thanks [@rucka](https://github.com/rucka)! - workflows: a step `when` combines `all`, `any` and `not` with card filters and typed output predicates (`is`, `gt`, `gte`, `lt`, `lte`, `exists`); a missing output is unknown, and only a true condition runs the step.

- [`79f750c`](https://github.com/foomakers/pair/commit/79f750c77ff56a7b7a4d9404810a27b9450030d5) Thanks [@rucka](https://github.com/rucka)! - workflows: step order is inferred from the outputs a step reads in `inputs` and `when`; dependency cycles fail validation; a new loop round resets the body outputs.

- [`79dfa8f`](https://github.com/foomakers/pair/commit/79dfa8fd758e8c57964d7fd072e81445f42f944c) Thanks [@rucka](https://github.com/rucka)! - workflows: a `when` gate on an include applies to the whole included workflow.

- [`6988dfe`](https://github.com/foomakers/pair/commit/6988dfe638c8111d5cc682269addde823e4163a2) Thanks [@rucka](https://github.com/rucka)! - workflows: simulate routing with dry-run.

- [`1689043`](https://github.com/foomakers/pair/commit/1689043a14204864c4c66a082ec42827d3390c7c) Thanks [@rucka](https://github.com/rucka)! - workflows: record and explain why each `when` ran or skipped a step or include, in state, telemetry, monitor and report.

- [`907725a`](https://github.com/foomakers/pair/commit/907725ac8914b2bbb8d2d2bd488f6cc02cb1ae8a) Thanks [@rucka](https://github.com/rucka)! - Publish workflow grammar, step kind, and library reference documentation with runnable examples.

- [`137c6c7`](https://github.com/foomakers/pair/commit/137c6c78ffe5e1d95758ff0072300fd6de2b685b) Thanks [@rucka](https://github.com/rucka)! - workflow-run: --root selects cards for any workflow; in-session selection via shared @pair/workflows module.

- [`e88ac46`](https://github.com/foomakers/pair/commit/e88ac464606a5e95cfeecf6c783e1a5c26d4abd8) Thanks [@rucka](https://github.com/rucka)! - Correct dry-run routing for conditional workflow includes.

- [`d79746c`](https://github.com/foomakers/pair/commit/d79746cdca343711ce098d41bdccef481576be1c) Thanks [@rucka](https://github.com/rucka)! - Move shipped Claude configurations, docs and examples to `claude-opus-5-6` and `claude-sonnet-5-6`.

- [`d8aab23`](https://github.com/foomakers/pair/commit/d8aab235cc7fa909a2cf8435faf7f8640e9c33e1) Thanks [@rucka](https://github.com/rucka)! - Preserve card assignment when updating an issue without an explicit assignee.

- [`06beb3b`](https://github.com/foomakers/pair/commit/06beb3ba514cdd7d7c7cfb185e929b96f30557ff) Thanks [@rucka](https://github.com/rucka)! - publish-pr: PR title honors explicit `## Naming & References` rules over template examples, updates the title of an existing PR and reads the host title back; template or KB default applies when adoption is silent.

- [`0ce064e`](https://github.com/foomakers/pair/commit/0ce064e987b7d1db9b369be773f281266f5ccb7f) Thanks [@rucka](https://github.com/rucka)! - Improve delivery recovery for blocked cards and exhausted review loops. Show the current status inline and keep detailed process diagnostics in verbose output.

## 0.5.2

### Minor Changes

- [`e1707f9`](https://github.com/foomakers/pair/commit/e1707f937dc48eb140e08a083224a24d85551798) Thanks [@rucka](https://github.com/rucka)! - Contract-gap revision seals deterministically: `seal` derives `changedRows` from the diff (union), auto-reattests a witness unchanged at HEAD (`witness unchanged at head`), reclassifies a red witness already green at head as a control; `publish` runs the adopted `format-command` on artifacts and restamps their digests.

- [`6d53c19`](https://github.com/foomakers/pair/commit/6d53c192b26d9544acd94e1263dd9cae6bef63df) Thanks [@rucka](https://github.com/rucka)! - Linear PM adapter: with `pm-tool: linear` (and `code-host: github`) the delivery cycle and the unattended loop read and write Linear issues through its GraphQL API (`LINEAR_API_KEY`, `linear-team`, `## State Mapping`). Card ids are `ENG-123` or the issue URL. Labels resolve to the issue team's or a workspace label, never another team's.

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

- [`e64ab51`](https://github.com/foomakers/pair/commit/e64ab51bcf5fc90fb6c2729918edeb7659d93116) Thanks [@rucka](https://github.com/rucka)! - Review: one stale-docs finding lists every outdated location ([#582](https://github.com/foomakers/pair/issues/582)). The review-phase skill runs a stale-claim sweep (whole PR diff + repository docs, the specific claim, not the topic) before writing a documentation finding and lists every location in that one finding — a generated mirror as `<mirror> ← <dataset path>`, fixed at the source; a later hit joins the same finding id. `cycle-state.mjs` refuses a `doc` group whose `allowedPaths` miss a listed location (`finding-location-outside-scope: <id>: <path>`; a directory covers its children, a generated mirror is exempt only when its source is in scope), so the green fix covers every place in one round.

## 0.5.1

## 0.4.3

## 0.4.2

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

## 0.4.0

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
  - Separate KB dataset release workflow and auto-download/cache manager
    for runtime KB consumption.
  - Multiple UX and reliability improvements: retry logic, TTY detection,
    streaming downloads, and improved error messages.
  - Minor fixes.

  This release is backward compatible and focuses on KB distribution and
  packaging features for adopters and teams managing private KBs.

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

## 0.1.0
